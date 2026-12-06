import * as NodeCrypto from "@effect/platform-node-shared/NodeCrypto";
import { it } from "@effect/vitest";
import {
  MAIA_PROTOCOL_VERSION,
  NODE_API_OPERATION_PATH,
  NODE_API_PAIRING_SCHEME,
} from "@maiaos/protocol";
import { connectNodeApi } from "@maiaos/sdk/node";
import { redeemPairingToFileEffect } from "@maiaos/sdk/node/effect";
import { Effect, FileSystem } from "effect";
import { expect } from "vitest";

import {
  createInteractionTestRepository,
  interactionCliError,
  interactionCliResult,
  interactionTestPlatform,
  interactionTestProfile,
  runInteractionTestCli,
  runInteractionTestCliWith,
  startInteractionTestNode,
  stopInteractionTestNode,
} from "../testing/built-interaction.js";

// D-228, N3: two built Nodes on loopback, one machine's CLI per root. The CLI
// of Node A joins Node B with a one-time code B's operator minted, then reads
// B over HTTP with the paired credential: by name, in every fan-out read and
// in `node list`. B's revocation shuts the credential out; removing B drops
// it from A's fleet.

type Connection = Awaited<ReturnType<typeof connectNodeApi>>;

const connect = (root: string) =>
  Effect.tryPromise((signal) =>
    connectNodeApi({
      profile: interactionTestProfile,
      runtimeRootOverride: root,
      signal,
    }),
  );

/** A person on the Node previews and confirms one pairing change. */
const changePairing = (
  { client }: Connection,
  change:
    | { readonly kind: "create"; readonly role: "operator" | "reader" }
    | { readonly kind: "revoke"; readonly pairingId: string },
  tag: string,
) =>
  Effect.gen(function* () {
    const preview = yield* Effect.tryPromise((signal) =>
      client.previewPairing(
        { change, commandId: `command_pair_${tag}` },
        { messageId: `request_pair_preview_${tag}`, signal },
      ),
    );
    const { method: _method, ...confirmation } = preview;
    return yield* Effect.tryPromise((signal) =>
      client.confirmPairing(confirmation, {
        messageId: `request_pair_confirm_${tag}`,
        signal,
      }),
    );
  });

type Merged = {
  readonly items: readonly { readonly name: string; readonly node: string }[];
};
type Listed = {
  readonly paired: readonly {
    readonly name: string;
    readonly origin: string;
    readonly reading: { readonly state: string };
    readonly role: string;
  }[];
};

it.live(
  "a CLI pairs with another Node by code and reads it by name, in fan-out reads and in node list, until revoked or removed",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const roots = yield* Effect.forEach(["a", "b"], (tag) =>
        fs.makeTempDirectoryScoped({
          directory: "/tmp",
          prefix: `m-pf-${tag}-`,
        }),
      );
      const [rootA = "", rootB = ""] = roots;
      const nodeA = yield* startInteractionTestNode(rootA, "paired-a");
      const nodeB = yield* startInteractionTestNode(rootB, "paired-b");
      const [a, b] = yield* Effect.all([connect(rootA), connect(rootB)]);
      const repository = yield* createInteractionTestRepository(rootB);
      yield* Effect.tryPromise((signal) =>
        b.client.registerProject(
          {
            commandId: "command_project_b",
            expectedRevision: "0",
            name: "On studio",
            rootPath: repository,
          },
          { messageId: "request_project_b", signal },
        ),
      );
      const minted = yield* changePairing(
        b,
        { kind: "create", role: "operator" },
        "create",
      );
      const origin = b.descriptor.endpoint.origin;
      const add = (code: string) =>
        runInteractionTestCliWith(rootA, {
          argv: [
            "node",
            "pair",
            "redeem",
            origin,
            "--client",
            "laptop",
            "--name",
            "studio",
            "--code-stdin",
          ],
          input: code,
        });

      const added = interactionCliResult(yield* add(minted.code ?? ""));
      expect(added).toMatchObject({
        clientId: "laptop",
        name: "studio",
        origin,
        pairingId: minted.pairingId,
        role: "operator",
      });
      const store = `${rootA}/.maia/clients/${interactionTestProfile}/nodes`;
      const modes = yield* Effect.forEach(
        [store, `${store}/studio.credential`, `${store}/studio.json`],
        (path) => Effect.map(fs.stat(path), (info) => info.mode & 0o777),
      );
      expect(modes).toEqual([0o700, 0o600, 0o600]);
      // A name already paired fails before the code reaches any Node.
      expect(interactionCliError(yield* add("c".repeat(43)))).toBe(
        "invalid_argument",
      );

      const listed = interactionCliResult(
        yield* runInteractionTestCli(rootA, ["node", "list"]),
      ) as Listed;
      expect(listed.paired).toEqual([
        expect.objectContaining({
          name: "studio",
          origin,
          reading: expect.objectContaining({ state: "live" }),
          role: "operator",
        }),
      ]);
      const byName = interactionCliResult(
        yield* runInteractionTestCli(rootA, [
          "--node",
          "studio",
          "project",
          "list",
        ]),
      ) as Merged;
      expect(byName.items.map(({ name }) => name)).toEqual(["On studio"]);
      const everywhere = interactionCliResult(
        yield* runInteractionTestCli(rootA, ["project", "list"]),
      ) as Merged;
      expect(everywhere.items).toEqual([
        expect.objectContaining({ name: "On studio", node: "studio" }),
      ]);

      yield* changePairing(
        b,
        { kind: "revoke", pairingId: minted.pairingId },
        "revoke",
      );
      expect(
        interactionCliError(
          yield* runInteractionTestCli(rootA, [
            "--node",
            "studio",
            "project",
            "list",
          ]),
        ),
      ).toBe("authentication_failed");

      expect(
        interactionCliResult(
          yield* runInteractionTestCli(rootA, [
            "node",
            "pair",
            "remove",
            "studio",
          ]),
        ),
      ).toMatchObject({ name: "studio", pairingId: minted.pairingId });
      expect(yield* fs.readDirectory(store)).toEqual([]);
      const alone = interactionCliResult(
        yield* runInteractionTestCli(rootA, ["project", "list"]),
      ) as Merged;
      expect(alone.items).toEqual([]);

      yield* stopInteractionTestNode(nodeA, a.client, []);
      yield* stopInteractionTestNode(nodeB, b.client, [minted.code ?? ""]);
    }).pipe(Effect.scoped, Effect.provide(interactionTestPlatform)),
  60_000,
);

/** D-356: two gateways a paired client may not add, with its key or off the Node's loopback. */
const REFUSED_GATEWAYS = [
  {
    method: "connection.gateway.create",
    parameters: {
      apiKey: "fake-gateway-key-not-real",
      baseUrl: "http://127.0.0.1:8080",
      commandId: "command_gateway_key",
      name: "gateway-key",
    },
  },
  {
    method: "connection.gateway.create",
    parameters: {
      apiKeyEnv: "MAIA_GATEWAY_API_KEY",
      baseUrl: "https://gateway.example.com",
      commandId: "command_gateway_remote",
      name: "gateway-remote",
    },
  },
] as const;

/** One request with a paired credential, straight to the Node API: its status and its body as sent. */
const sendPaired = (
  origin: string,
  credential: string,
  payload: (typeof REFUSED_GATEWAYS)[number],
) =>
  Effect.gen(function* () {
    const response = yield* Effect.tryPromise((signal) =>
      fetch(`${origin}${NODE_API_OPERATION_PATH}`, {
        body: JSON.stringify({
          kind: "request",
          messageId: `request_${payload.parameters.commandId}`,
          payload,
          protocolVersion: MAIA_PROTOCOL_VERSION,
        }),
        headers: new Headers([
          ["authorization", `${NODE_API_PAIRING_SCHEME} ${credential}`],
          ["content-type", "application/json"],
        ]),
        method: "POST",
        signal,
      }),
    );
    const body = yield* Effect.tryPromise(() => response.text());
    return { body, status: response.status };
  });

const errorCodeOf = (body: string): unknown =>
  Reflect.get(
    Reflect.get(Reflect.get(JSON.parse(body) as object, "payload"), "error"),
    "code",
  );

it.live(
  "a paired operator on loopback adds no gateway that carries its key or sits off the Node's loopback, and no handler runs",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped({
        directory: "/tmp",
        prefix: "m-pg-",
      });
      const node = yield* startInteractionTestNode(root, "paired-gateway");
      const operator = yield* connect(root);
      const minted = yield* changePairing(
        operator,
        { kind: "create", role: "operator" },
        "gateway",
      );
      const origin = operator.descriptor.endpoint.origin;
      const credentialPath = `${root}/gateway.credential`;
      yield* redeemPairingToFileEffect({
        clientId: "laptop",
        code: minted.code ?? "",
        credentialPath,
        origin,
      }).pipe(Effect.provide(NodeCrypto.layer));
      const credential = (yield* fs.readFileString(credentialPath)).trim();

      const answers = yield* Effect.forEach(REFUSED_GATEWAYS, (payload) =>
        sendPaired(origin, credential, payload),
      );
      expect(answers.map(({ status }) => status)).toEqual([403, 403]);
      expect(answers.map(({ body }) => errorCodeOf(body))).toEqual([
        "role_denied",
        "role_denied",
      ]);
      expect(answers[0]?.body).toContain("never sends an API key");
      expect(answers[1]?.body).toContain("loopback base URL");
      expect(answers.map(({ body }) => body).join("\n")).not.toContain(
        "not-real",
      );
      const listed = yield* Effect.tryPromise((signal) =>
        operator.client.listConnections(
          { limit: 50 },
          { messageId: "request_list_gateways", signal },
        ),
      );
      expect(
        listed.items.filter(({ executor }) => executor === "gateway"),
      ).toEqual([]);

      yield* stopInteractionTestNode(node, operator.client, [
        minted.code ?? "",
        credential,
        "fake-gateway-key-not-real",
      ]);
    }).pipe(Effect.scoped, Effect.provide(interactionTestPlatform)),
  60_000,
);
