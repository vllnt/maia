import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

import * as NodeChildProcessSpawner from "@effect/platform-node-shared/NodeChildProcessSpawner";
import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import * as NodePath from "@effect/platform-node-shared/NodePath";
import { it } from "@effect/vitest";
import { resolveCurrentLocalNodeProfileLocation } from "@maiaos/protocol/node-profile";
import { connectNodeApi } from "@maiaos/sdk/node";
import { Deferred, Effect, FileSystem, Layer, Stream } from "effect";
import * as ChildProcess from "effect/process/ChildProcess";
import { expect } from "vitest";

import { builtNodeHeadroomEnvironment } from "../testing/built-node-environment.js";
import { seedSessionTestWorkspace } from "../testing/database.js";

import { SHIPPED_MAIA } from "./shipped-definitions.js";

type CliResult = {
  ok: boolean;
  result: {
    delivery: string;
    grant: unknown;
    inputDigest: string;
    operationIds: string[];
    proof: string;
    session: { agentDefinitionRef: unknown; revision: string };
    sessionId: string;
  };
};

const nodeBin = fileURLToPath(
  new URL("../../dist/bin/maia-node.mjs", import.meta.url),
);
const cliBin = fileURLToPath(
  new URL("../../../../apps/cli/dist/bin/maia.mjs", import.meta.url),
);
const platform = Layer.mergeAll(
  NodeFileSystem.layer,
  NodePath.layer,
  NodeChildProcessSpawner.layer.pipe(
    Layer.provide(Layer.merge(NodeFileSystem.layer, NodePath.layer)),
  ),
);

// Reuses the shipped-definition built-process fixture; Workspace setup is
// seeded offline so this grant qualification never invokes Git or a provider.
it.live(
  "built CLI grants exact bound Session permissions without enabling activation",
  () =>
    Effect.gen(function* () {
      expect(process.versions.node).toBe("24.22.1");
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped({
        directory: "/tmp",
        prefix: "m-bg-",
      });
      const profile = "built-grants";
      const location = resolveCurrentLocalNodeProfileLocation({
        profile,
        runtimeRootOverride: root,
      });
      const databasePath = join(location.runtimeDirectory, "maia.sqlite");
      const environment = Object.fromEntries([
        ["HOME", root],
        ["USERPROFILE", root],
        ["TMPDIR", root],
        ["MAIA_CLI_TEST_MODE", "1"],
        ["MAIA_CLI_TEST_RUNTIME_ROOT", root],
        ...Object.entries(builtNodeHeadroomEnvironment),
        ["MAIA_NODE_TEST_MODE", "1"],
        ["MAIA_NODE_TEST_RUNTIME_ROOT", root],
        ["MAIA_NODE_TEST_COOPERATIVE_PROCESS_FIXTURE", "1"],
        ["PATH", `${dirname(process.execPath)}:/usr/bin:/bin`],
      ]);
      const start = () =>
        Effect.gen(function* () {
          const ready = yield* Deferred.make<true>();
          const handle = yield* ChildProcess.make(
            process.execPath,
            [nodeBin, "--desktop", "--profile", profile, "--json"],
            {
              cwd: root,
              env: environment,
              extendEnv: false,
              forceKillAfter: "2 seconds",
              killSignal: "SIGTERM",
              stderr: "pipe",
              stdin: "ignore",
              stdout: "pipe",
            },
          );
          yield* handle.stdout.pipe(
            Stream.decodeText,
            Stream.splitLines,
            Stream.runForEach((line) =>
              line.includes('"maia.node-api.ready"')
                ? Deferred.succeed(ready, true)
                : Effect.void,
            ),
            Effect.forkScoped,
          );
          yield* handle.stderr.pipe(Stream.runDrain, Effect.forkScoped);
          yield* Deferred.await(ready).pipe(
            Effect.raceFirst(
              handle.exitCode.pipe(
                Effect.flatMap((code) =>
                  Effect.fail(
                    new Error(`Node exited before readiness (${String(code)})`),
                  ),
                ),
              ),
            ),
            Effect.timeout("8 seconds"),
          );
          return handle;
        });
      const stop = (handle: Effect.Success<ReturnType<typeof start>>) =>
        Effect.gen(function* () {
          const connection = yield* Effect.tryPromise(() =>
            connectNodeApi({ profile, runtimeRootOverride: root }),
          );
          yield* Effect.tryPromise((signal) =>
            connection.client.shutdown({
              messageId: "built_grants_shutdown",
              signal,
            }),
          );
          expect(
            Number(yield* handle.exitCode.pipe(Effect.timeout("10 seconds"))),
          ).toBe(0);
          expect(
            yield* fs.exists(
              join(location.runtimeDirectory, "connection.json"),
            ),
          ).toBe(false);
        });
      const cli = (
        arguments_: readonly string[],
        input?: unknown,
        success = true,
      ) =>
        Effect.gen(function* () {
          const handle = yield* ChildProcess.make(
            process.execPath,
            [cliBin, "--profile", profile, ...arguments_, "--json"],
            {
              cwd: root,
              env: environment,
              extendEnv: false,
              stderr: "pipe",
              stdin:
                input === undefined
                  ? "ignore"
                  : Stream.make(Buffer.from(JSON.stringify(input))),
              stdout: "pipe",
            },
          );
          const capture = (stream: typeof handle.stdout) =>
            stream.pipe(
              Stream.decodeText,
              Stream.runFold(
                () => "",
                (text, chunk) => {
                  if (
                    Buffer.byteLength(text) + Buffer.byteLength(chunk) >
                    65_536
                  )
                    throw new Error("CLI capture exceeded budget");
                  return text + chunk;
                },
              ),
            );
          const [stdout, stderr, code] = yield* Effect.all(
            [capture(handle.stdout), capture(handle.stderr), handle.exitCode],
            { concurrency: "unbounded" },
          );
          // Do not include captured proof-bearing output in assertion diagnostics.
          expect(Number(code) === 0).toBe(success);
          if (!success) {
            expect(stdout).toBe("");
            return JSON.parse(stderr) as CliResult;
          }
          expect(stderr).toBe("");
          return (JSON.parse(stdout) as { result: CliResult }).result;
        }).pipe(Effect.scoped, Effect.timeout("10 seconds"));
      const database = <T>(readOnly: boolean, run: (db: DatabaseSync) => T) =>
        Effect.acquireUseRelease(
          Effect.sync(() => new DatabaseSync(databasePath, { readOnly })),
          (db) => Effect.sync(() => run(db)),
          (db) =>
            Effect.sync(() => {
              db.close();
            }),
        );
      const state = () =>
        database(true, (db) =>
          JSON.stringify(
            Object.fromEntries(
              [
                "session_agent_permission_previews",
                "session_agent_permissions",
                "command_receipts",
                "domain_events",
                "aggregate_revisions",
                "sessions",
                "session_runtime_activations",
              ].map((table) => [
                table,
                // A restart journals Node lifecycle events; the grant state excludes them.
                db
                  .prepare(
                    `SELECT * FROM ${table}${table === "domain_events" || table === "aggregate_revisions" ? " WHERE aggregate_type != 'node'" : ""}`,
                  )
                  .all(),
              ]),
            ),
          ),
        );

      const bootstrap = yield* start();
      yield* stop(bootstrap);
      yield* database(false, (db) => {
        seedSessionTestWorkspace(db, {
          projectId: "project_grants",
          revision: 2n,
          workspaceId: "workspace_grants",
        });
      });
      const first = yield* start();
      const created = yield* cli([
        "session",
        "create",
        "--workspace",
        "workspace_grants",
        "--command-id",
        "command_bound_grants",
        "--agent-definition",
        "maia",
        "--agent-definition-version",
        "1",
        "--agent-definition-digest",
        SHIPPED_MAIA.reference.contentDigest,
      ]);
      const sessionId = created.result.sessionId;
      const shown = yield* cli(["session", "show", sessionId]);
      expect(shown.result.session.agentDefinitionRef).toEqual(
        SHIPPED_MAIA.reference,
      );
      const parameters = {
        commandId: "command_permission_grants",
        definitionRef: SHIPPED_MAIA.reference,
        expectedSessionRevision: shown.result.session.revision,
        expectedWorkspaceRevision: "2",
        operationIds: ["session.show", "session.list"],
        sessionId,
        workspaceId: "workspace_grants",
      };
      const preview = (yield* cli(
        ["session", "agent-permission", "set", "--input-stdin", "--dry-run"],
        parameters,
      )).result;
      expect(preview.operationIds).toEqual(["session.list", "session.show"]);
      const confirmation = {
        ...parameters,
        inputDigest: preview.inputDigest,
        proof: preview.proof,
      };
      const before = yield* state();
      const rejected = yield* cli(
        ["session", "agent-permission", "set", "--confirm-stdin"],
        { ...confirmation, proof: "A".repeat(43) },
        false,
      );
      expect(rejected.ok).toBe(false);
      expect((yield* state()) === before).toBe(true);
      const committed = (yield* cli(
        ["session", "agent-permission", "set", "--confirm-stdin"],
        confirmation,
      )).result;
      expect(committed.delivery).toBe("new");
      expect(committed.grant).toMatchObject({
        actorId: "actor_local_user",
        operationIds: ["session.list", "session.show"],
        sessionId,
        workspaceId: "workspace_grants",
      });
      expect(JSON.stringify(committed).includes(preview.proof)).toBe(false);
      const after = yield* state();
      const duplicate = (yield* cli(
        ["session", "agent-permission", "set", "--confirm-stdin"],
        confirmation,
      )).result;
      expect(duplicate).toEqual({ ...committed, delivery: "duplicate" });
      expect((yield* state()) === after).toBe(true);
      yield* stop(first);
      const second = yield* start();
      const replay = (yield* cli(
        ["session", "agent-permission", "set", "--confirm-stdin"],
        confirmation,
      )).result;
      expect(replay).toEqual({ ...committed, delivery: "duplicate" });
      expect((yield* state()) === after).toBe(true);
      const denied = yield* cli(
        [
          "session",
          "start",
          sessionId,
          "--expected-revision",
          parameters.expectedSessionRevision,
          "--command-id",
          "command_bound_start",
        ],
        undefined,
        false,
      );
      expect(JSON.stringify(denied).includes("command_not_implemented")).toBe(
        true,
      );
      expect((yield* state()) === after).toBe(true);
      yield* stop(second);
      yield* database(true, (db) => {
        expect(db.prepare("PRAGMA quick_check").get()).toHaveProperty(
          "quick_check",
          "ok",
        );
        expect(
          db.prepare("SELECT * FROM session_agent_permissions").all(),
        ).toHaveLength(1);
        expect(
          db.prepare("SELECT * FROM session_runtime_activations").all(),
        ).toHaveLength(0);
      });
    }).pipe(Effect.scoped, Effect.provide(platform)),
  { timeout: 60_000 },
);
