import { it } from "@effect/vitest";
import {
  MAIA_PROTOCOL_VERSION,
  NODE_API_OPERATION_PATH,
  reachConfirmResultSchema,
  reachPreviewResultSchema,
} from "@maiaos/protocol";
import { connectNodeApi } from "@maiaos/sdk/node";
import { Effect, FileSystem } from "effect";
import { describe, expect } from "vitest";

import {
  createInteractionTestRepository,
  interactionCliError,
  interactionCliResult,
  interactionTestPlatform,
  interactionTestProfile,
  runInteractionTestCliWith,
  startInteractionTestNode,
  stopInteractionTestNode,
} from "../testing/built-interaction.js";
import { freePort, listeningAddresses } from "../testing/processes/index.js";

// D-230, N2: the built CLI runs its suite through the built Node's
// private-network listener. The listener binds 127.0.0.2, an address in the
// loopback range, on a port the test owns; the CLI reaches it through the test
// origin variable, which CLI test mode alone reads. The Node is a child
// process, so the test reads its sockets from /proc/<pid>/fd.

const ADDRESS = "127.0.0.2";

describe.skipIf(process.platform !== "linux")(
  "the built CLI through the private-network listener",
  () => {
    it.live(
      "runs the CLI suite behind the operator's bearer, refuses a request without credentials and changes reach from loopback only",
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const root = yield* fs.makeTempDirectoryScoped({
            directory: "/tmp",
            prefix: "m-n2c-",
          });
          const node = yield* startInteractionTestNode(root, "reach-cli");
          const connection = yield* Effect.tryPromise((signal) =>
            connectNodeApi({
              profile: interactionTestProfile,
              runtimeRootOverride: root,
              signal,
            }),
          );
          const credential = (yield* fs.readFileString(
            connection.descriptor.credentialPath,
          )).trim();
          const loopback = `127.0.0.1:${new URL(connection.descriptor.endpoint.origin).port}`;
          const port = yield* Effect.tryPromise(() => freePort(ADDRESS));
          const bind = `${ADDRESS}:${String(port)}`;
          const origin = `http://${bind}`;
          const listeners = () => listeningAddresses(Number(node.handle.pid));
          const cli = (
            argv: readonly string[],
            options: {
              readonly input?: unknown;
              readonly origin?: string;
            } = {},
          ) =>
            runInteractionTestCliWith(root, {
              argv,
              ...(options.input === undefined ? {} : { input: options.input }),
              ...(options.origin === undefined
                ? {}
                : {
                    environment: Object.fromEntries([
                      ["MAIA_CLI_TEST_NODE_ORIGIN", options.origin],
                    ]),
                  }),
            });
          const result = (
            argv: readonly string[],
            options?: Parameters<typeof cli>[1],
          ) => cli(argv, options).pipe(Effect.map(interactionCliResult));
          const post = (authorization?: string) =>
            Effect.gen(function* () {
              const response = yield* Effect.tryPromise((signal) =>
                fetch(`${origin}${NODE_API_OPERATION_PATH}`, {
                  body: JSON.stringify({
                    kind: "request",
                    messageId: "reach_status",
                    payload: { method: "node.status", parameters: {} },
                    protocolVersion: MAIA_PROTOCOL_VERSION,
                  }),
                  headers: [
                    ["content-type", "application/json"],
                    ...(authorization === undefined
                      ? []
                      : [["authorization", authorization] as [string, string]]),
                  ],
                  method: "POST",
                  signal,
                }),
              );
              return {
                body: yield* Effect.tryPromise(() => response.json()),
                status: response.status,
              };
            });

          // A default install listens on loopback alone and reports reach off.
          expect(listeners()).toEqual([loopback]);
          expect(yield* result(["node", "reach", "show"])).toMatchObject({
            revision: "0",
            state: "off",
          });

          // Turning reach on needs a confirmation: with no person to ask, a bare enable fails.
          expect(
            interactionCliError(
              yield* cli(["node", "reach", "enable", bind, "--no-input"]),
            ),
          ).toBe("invalid_argument");
          expect(listeners()).toEqual([loopback]);

          // The preview names the cleartext transport and changes nothing.
          const preview = reachPreviewResultSchema.parse(
            yield* result(["node", "reach", "enable", bind, "--dry-run"]),
          );
          expect(preview.transport).toBe("cleartext-http");
          expect(listeners()).toEqual([loopback]);

          // The confirmation applies the previewed setting, warns of the cleartext transport and returns a receipt.
          const applied = yield* cli(
            ["node", "reach", "enable", "--confirm-stdin"],
            { input: preview },
          );
          expect(applied.code).toBe(0);
          expect(applied.stderr).toMatch(/^Warning: unencrypted HTTP, no TLS/u);
          const confirmed = reachConfirmResultSchema.parse(
            (
              JSON.parse(applied.stdout) as {
                readonly result: { readonly result: unknown };
              }
            ).result.result,
          );
          expect(confirmed).toMatchObject({
            applied: { state: "listening" },
            replayed: false,
            revision: "1",
          });
          expect(listeners()).toEqual([loopback, bind].sort());
          expect(
            yield* result(["receipt", "show", preview.commandId]),
          ).toMatchObject({
            receipt: {
              commandId: preview.commandId,
              method: "node.reach.confirm",
              receiptId: confirmed.receiptId,
              state: "succeeded",
            },
          });

          // The suite through the reach origin, each command with exit 0.
          const repository = yield* createInteractionTestRepository(root);
          const reach = { origin };
          const registered = (yield* result(
            [
              "project",
              "register",
              repository,
              "--name",
              "reach-fixture",
              "--command-id",
              "command_reach_project",
            ],
            reach,
          )) as { readonly workspaceId: string };
          const created = (yield* result(
            [
              "session",
              "create",
              "--workspace",
              registered.workspaceId,
              "--command-id",
              "command_reach_session",
            ],
            reach,
          )) as { readonly sessionId: string };
          yield* Effect.forEach(
            [
              ["status"],
              ["node", "reach", "show"],
              ["project", "list"],
              ["session", "show", created.sessionId],
              ["receipt", "list"],
              ["events", "read", "--limit", "5"],
            ],
            (argv) => result(argv, reach),
          );

          // The traffic used reach: the listener refuses a reach change that loopback serves.
          expect(
            interactionCliError(
              yield* cli(["node", "reach", "disable", "--dry-run"], reach),
            ),
          ).toBe("role_denied");
          expect(
            yield* result(["node", "reach", "disable", "--dry-run"]),
          ).toMatchObject({ method: "node.reach.preview" });
          // An origin without a listener fails; the CLI does not fall back to loopback.
          const idle = `http://${ADDRESS}:${String(yield* Effect.tryPromise(() => freePort(ADDRESS)))}`;
          expect(
            interactionCliError(yield* cli(["status"], { origin: idle })),
          ).toBe("node_unavailable");

          // The listener refuses a request without credentials and one with a wrong bearer.
          const anonymous = yield* post();
          expect(anonymous.status).toBe(401);
          expect(anonymous.body).toMatchObject({
            payload: { error: { code: "authentication_failed" }, ok: false },
          });
          const forged = yield* post(`Bearer ${credential.slice(1)}x`);
          expect(forged.status).toBe(401);
          expect(forged.body).toMatchObject({
            payload: { error: { code: "authentication_failed" }, ok: false },
          });

          // Clean-up: disable reach over loopback, then stop the Node.
          const disable = reachPreviewResultSchema.parse(
            yield* result(["node", "reach", "disable", "--dry-run"]),
          );
          expect(
            reachConfirmResultSchema.parse(
              yield* result(["node", "reach", "disable", "--confirm-stdin"], {
                input: disable,
              }),
            ).applied,
          ).toEqual({ state: "off" });
          expect(listeners()).toEqual([loopback]);
          expect(interactionCliError(yield* cli(["status"], reach))).toBe(
            "node_unavailable",
          );
          yield* stopInteractionTestNode(node, connection.client, [credential]);
        }).pipe(Effect.scoped, Effect.provide(interactionTestPlatform)),
      90_000,
    );
  },
);
