import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { it } from "@effect/vitest";
import {
  type AgentDefinition,
  encodeAgentDefinition,
} from "@maiaos/protocol/agent-definition";
import { Effect } from "effect";
import { expect } from "vitest";

import { AgentDefinitionResolver } from "../../agent/index.js";
import { RepositoryInspector } from "../../project-workspace/repository/index.js";
import { makeNodeRuntimeError } from "../../runtime/errors/index.js";
import { nodeDatabaseInternals } from "../../storage/database/index.js";
import {
  applyMigrations,
  configureDatabase,
  LATEST_SCHEMA_VERSION,
} from "../../storage/schema/index.js";
import {
  seedSessionTestPrimaryCheckout,
  seedSessionTestWorkspace,
  sessionTestRecordedAt,
} from "../../testing/database.js";
import {
  readDefinitionSnapshot,
  sessionStartRequestDigest,
} from "../storage/record/index.js";

import {
  reconcileSessionActivations,
  scheduleNewSessionActivation,
} from "./activation.js";
import { executeSessionRequest } from "./requests.js";

const definition: AgentDefinition = {
  key: "reader",
  name: "Reader",
  prompt: "Read carefully.",
  provenance: {
    kind: "user",
    source: {
      contentDigest: `sha256:${"a".repeat(64)}`,
      key: "source",
      version: "1",
    },
  },
  requestedOperationIds: ["session.show"],
  schemaVersion: "maia.agent-definition/v1",
  skillRefs: [],
  version: "1",
};
const reference = {
  contentDigest: `sha256:${createHash("sha256").update(encodeAgentDefinition(definition)).digest("hex")}`,
  key: definition.key,
  version: definition.version,
};

it.effect(
  "public creation rejects unavailable exact pins without writes and replays across SQLite reopen without a catalog",
  () =>
    Effect.gen(function* () {
      const root = yield* Effect.acquireRelease(
        Effect.sync(() => mkdtempSync(join(tmpdir(), "maia-definition-"))),
        (path) =>
          Effect.sync(() => {
            rmSync(path, { force: true, recursive: true });
          }),
      );
      const paths = {
        connectionDescriptorPath: join(root, "connection.json"),
        credentialPath: join(root, "auth.token"),
        databasePath: join(root, "maia.sqlite"),
        endpointAddress: join(root, "node.sock"),
        lockPath: join(root, "instance.lock"),
        observabilityPath: join(root, "events.ndjson"),
        profile: "test",
        runtimeDirectory: root,
        stateDirectory: root,
        transport: "unix" as const,
      };
      yield* Effect.sync(() => {
        const db = new DatabaseSync(paths.databasePath);
        try {
          configureDatabase(db);
          applyMigrations(db, LATEST_SCHEMA_VERSION, sessionTestRecordedAt);
          seedSessionTestWorkspace(db, {
            projectId: "project_01",
            revision: 2n,
            workspaceId: "workspace_01",
          });
        } finally {
          db.close();
        }
      });
      const definitions = yield* AgentDefinitionResolver;
      const inspector = RepositoryInspector.of({
        inspect: () => Effect.die("unexpected inspection"),
        revalidate: () => Effect.die("unexpected revalidation"),
      });
      const parameters = {
        commandId: "command_bound",
        definitionRef: reference,
        expectedRevision: "0" as const,
        workspaceId: "workspace_01",
      };
      const acquire = nodeDatabaseInternals.acquireAtVersion(
        paths,
        LATEST_SCHEMA_VERSION,
      );
      const created = yield* Effect.scoped(
        Effect.gen(function* () {
          const database = yield* Effect.acquireRelease(acquire, (db) =>
            db.release.pipe(Effect.orDie),
          );
          const services = {
            database,
            definitions,
            inspector,
            runtime: { maiaVersion: "0.0.0", runtimeDirectory: root },
          };
          yield* Effect.forEach(
            [
              { key: "unknown" },
              { version: "2" },
              { contentDigest: `sha256:${"b".repeat(64)}` },
            ],
            (patch) =>
              Effect.gen(function* () {
                const error = yield* executeSessionRequest(services, {
                  method: "session.create",
                  parameters: {
                    ...parameters,
                    definitionRef: { ...reference, ...patch },
                  },
                }).pipe(Effect.flip);
                expect(error.code).toBe("resource_not_found");
              }),
            { discard: true },
          );
          yield* Effect.sync(() => {
            const db = new DatabaseSync(paths.databasePath);
            try {
              [
                "sessions",
                "session_agent_definitions",
                "session_mailboxes",
                "command_receipts",
                "domain_events",
              ].forEach((table) => {
                expect(
                  db.prepare(`SELECT count(*) AS n FROM ${table}`).get(),
                ).toEqual({ n: 0 });
              });
            } finally {
              db.close();
            }
          });
          const result = yield* executeSessionRequest(services, {
            method: "session.create",
            parameters,
          });
          if (!("session" in result))
            return yield* Effect.die("missing session");
          const denied = yield* executeSessionRequest(services, {
            method: "session.start",
            parameters: {
              commandId: "command_start_bound",
              expectedRevision: "1",
              sessionId: result.session.id,
            },
          }).pipe(Effect.flip);
          expect(denied.code).toBe("command_not_implemented");
          const spawnParameters = {
            ...parameters,
            commandId: "spawn_bound",
            harness: "maia-agent" as const,
            parentSessionId: result.session.id,
          };
          yield* Effect.forEach(
            [
              { key: "unknown" },
              { version: "2" },
              { contentDigest: `sha256:${"b".repeat(64)}` },
            ],
            (patch) =>
              Effect.gen(function* () {
                const error = yield* executeSessionRequest(services, {
                  method: "session.spawn",
                  parameters: {
                    ...spawnParameters,
                    definitionRef: { ...reference, ...patch },
                  },
                }).pipe(Effect.flip);
                expect(error.code).toBe("resource_not_found");
              }),
            { discard: true },
          );
          yield* Effect.sync(() => {
            const db = new DatabaseSync(paths.databasePath);
            try {
              [
                "sessions",
                "session_agent_definitions",
                "session_mailboxes",
                "command_receipts",
                "domain_events",
              ].forEach((table) => {
                expect(
                  db.prepare(`SELECT count(*) AS n FROM ${table}`).get(),
                ).toEqual({ n: 1 });
              });
              expect(
                db.prepare("SELECT count(*) AS n FROM session_spawns").get(),
              ).toEqual({ n: 0 });
            } finally {
              db.close();
            }
          });
          const child = yield* executeSessionRequest(services, {
            method: "session.spawn",
            parameters: spawnParameters,
          });
          if (!("session" in child)) return yield* Effect.die("missing child");
          expect(child.session.agentDefinitionRef).toEqual(reference);
          expect(
            (yield* database.showSession(child.session.id)).session,
          ).toEqual(child.session);
          expect(
            (yield* database.listSessions({
              afterCursor: "0",
              limit: 10,
              projectId: "project_01",
            })).items,
          ).toContainEqual(child.session);
          const childDenied = yield* executeSessionRequest(services, {
            method: "session.start",
            parameters: {
              commandId: "start_spawn_bound",
              expectedRevision: "1",
              sessionId: child.session.id,
            },
          }).pipe(Effect.flip);
          expect(childDenied.code).toBe("command_not_implemented");
          return { ...result, child };
        }),
      );
      yield* Effect.scoped(
        Effect.gen(function* () {
          const database = yield* Effect.acquireRelease(acquire, (db) =>
            db.release.pipe(Effect.orDie),
          );
          const services = {
            database,
            inspector,
            runtime: { maiaVersion: "0.0.0", runtimeDirectory: root },
          };
          const replay = yield* executeSessionRequest(services, {
            method: "session.create",
            parameters,
          });
          const { child, ...creation } = created;
          expect(replay).toEqual({ ...creation, delivery: "duplicate" });
          const spawnParameters = {
            ...parameters,
            commandId: "spawn_bound",
            harness: "maia-agent" as const,
            parentSessionId: created.session.id,
          };
          expect(
            yield* executeSessionRequest(services, {
              method: "session.spawn",
              parameters: spawnParameters,
            }),
          ).toEqual({ ...child, delivery: "duplicate" });
          expect(
            (yield* database.showSession(child.session.id)).session,
          ).toEqual(child.session);
          const spawnConflict = yield* executeSessionRequest(services, {
            method: "session.spawn",
            parameters: {
              ...spawnParameters,
              definitionRef: { ...reference, key: "other" },
            },
          }).pipe(Effect.flip);
          expect(spawnConflict.code).toBe("storage_conflict");
          const spawnUnavailable = yield* executeSessionRequest(services, {
            method: "session.spawn",
            parameters: { ...spawnParameters, commandId: "spawn_no_catalog" },
          }).pipe(Effect.flip);
          expect(spawnUnavailable.code).toBe("resource_not_found");
          const conflict = yield* executeSessionRequest(services, {
            method: "session.create",
            parameters: {
              ...parameters,
              definitionRef: { ...reference, key: "other" },
            },
          }).pipe(Effect.flip);
          expect(conflict.code).toBe("storage_conflict");
          const unavailable = yield* executeSessionRequest(services, {
            method: "session.create",
            parameters: { ...parameters, commandId: "command_no_catalog" },
          }).pipe(Effect.flip);
          expect(unavailable.code).toBe("resource_not_found");
          yield* Effect.sync(() => {
            const db = new DatabaseSync(paths.databasePath);
            try {
              configureDatabase(db);
              expect(readDefinitionSnapshot(db, child.session.id)).toEqual({
                definition,
                reference,
              });
              expect(readDefinitionSnapshot(db, created.session.id)).toEqual({
                definition,
                reference,
              });
              expect(() =>
                db
                  .prepare(
                    "UPDATE session_agent_definitions SET session_id = ? WHERE session_id = ?",
                  )
                  .run("other", created.session.id),
              ).toThrow();
              expect(() =>
                db
                  .prepare(
                    "INSERT INTO session_agent_definitions VALUES (?, ?)",
                  )
                  .run("missing", JSON.stringify({ definition, reference })),
              ).toThrow();
              expect(() =>
                db
                  .prepare(
                    "INSERT OR REPLACE INTO session_agent_definitions VALUES (?, ?)",
                  )
                  .run(
                    created.session.id,
                    JSON.stringify({
                      definition: { ...definition, prompt: "replacement" },
                      reference,
                    }),
                  ),
              ).toThrow();
              expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
              expect(
                db
                  .prepare(
                    "SELECT count(*) AS n FROM session_runtime_activations",
                  )
                  .get(),
              ).toEqual({ n: 0 });
              seedSessionTestPrimaryCheckout(db, {
                path: "/repositories/fixture",
                workspaceId: "workspace_01",
              });
            } finally {
              db.close();
            }
          });
          // Construct otherwise unreachable bound activation records to exercise
          // defense in depth independently of the public start rejection.
          yield* Effect.forEach(
            ["queued", "ready"] as const,
            (mode) =>
              Effect.gen(function* () {
                const unbound = yield* executeSessionRequest(services, {
                  method: "session.create",
                  parameters: {
                    commandId: `command_${mode}`,
                    expectedRevision: "0",
                    workspaceId: "workspace_01",
                  },
                });
                if (!("session" in unbound))
                  return yield* Effect.die("missing session");
                const startParameters = {
                  commandId: `start_${mode}`,
                  expectedRevision: "1",
                  sessionId: unbound.session.id,
                };
                yield* database.startSession({
                  actorId: "actor_local_user",
                  parameters: startParameters,
                  provider: {
                    model: "openai-codex/gpt-5.5",
                    poolId: "pool_default",
                    providerId: "openai-codex",
                  },
                  requestDigest: sessionStartRequestDigest(startParameters),
                });
                if (mode === "ready") {
                  yield* database.claimQueuedSessionActivation(
                    unbound.session.id,
                  );
                  yield* database.completeSessionActivation({
                    executableVersion: "0.147.0",
                    runtimeSessionId: "runtime_session",
                    runtimeThreadId: "runtime_thread",
                    sessionId: unbound.session.id,
                  });
                }
                yield* Effect.sync(() => {
                  const db = new DatabaseSync(paths.databasePath);
                  try {
                    configureDatabase(db);
                    db.prepare(
                      "INSERT INTO session_agent_definitions VALUES (?, ?)",
                    ).run(
                      unbound.session.id,
                      JSON.stringify({ definition, reference }),
                    );
                  } finally {
                    db.close();
                  }
                });
                const guarded = {
                  ...services,
                  inspector: RepositoryInspector.of({
                    inspect: () => Effect.die("unexpected inspection"),
                    revalidate: () => Effect.void,
                  }),
                  pi: {
                    activateSession: () => Effect.die("bound worker admission"),
                    interruptRunningTurn: () =>
                      Effect.die("unexpected interrupt"),
                    wakeSession: () => Effect.die("unexpected wake"),
                  },
                };
                const rejection = yield* (
                  mode === "queued"
                    ? scheduleNewSessionActivation(guarded, unbound.session.id)
                    : reconcileSessionActivations(guarded)
                ).pipe(Effect.flip);
                expect(rejection).toMatchObject({
                  code: "command_not_implemented",
                  message:
                    "Bound Agent definition activation denied: explicit_agent_grant_unavailable.",
                });
              }),
            { discard: true },
          );
        }),
      );
    }).pipe(
      Effect.provide(
        AgentDefinitionResolver.layer([{ definition, reference }]),
      ),
      Effect.scoped,
    ),
);

it.effect(
  "creation refuses an executor this Node cannot launch, with the fix, and writes nothing",
  () =>
    Effect.gen(function* () {
      const root = yield* Effect.acquireRelease(
        Effect.sync(() => mkdtempSync(join(tmpdir(), "maia-unusable-"))),
        (path) =>
          Effect.sync(() => {
            rmSync(path, { force: true, recursive: true });
          }),
      );
      const paths = {
        connectionDescriptorPath: join(root, "connection.json"),
        credentialPath: join(root, "auth.token"),
        databasePath: join(root, "maia.sqlite"),
        endpointAddress: join(root, "node.sock"),
        lockPath: join(root, "instance.lock"),
        observabilityPath: join(root, "events.ndjson"),
        profile: "test",
        runtimeDirectory: root,
        stateDirectory: root,
        transport: "unix" as const,
      };
      const database = yield* Effect.acquireRelease(
        nodeDatabaseInternals.acquireAtVersion(paths, LATEST_SCHEMA_VERSION),
        (db) => db.release.pipe(Effect.orDie),
      );
      const unapproved =
        "Codex is not authorized on this node. Run 'maia integration codex plan' and 'apply'.";
      const services = {
        database,
        executors: (kind: "claude-code" | "codex-cli") =>
          kind === "codex-cli"
            ? {
                activateSession: () => Effect.die("must not activate"),
                interruptRunningTurn: () => Effect.die("must not interrupt"),
                observeSessions: Effect.succeed([]),
                requireUsable: Effect.fail(
                  makeNodeRuntimeError("command_not_implemented", unapproved),
                ),
                stopSession: () => Effect.succeed(true),
                wakeSession: () => Effect.void,
              }
            : undefined,
        inspector: RepositoryInspector.of({
          inspect: () => Effect.die("unexpected inspection"),
          revalidate: () => Effect.die("unexpected revalidation"),
        }),
        runtime: { maiaVersion: "0.0.0", runtimeDirectory: root },
      };
      const create = (executor: "claude-code" | "codex-cli") =>
        executeSessionRequest(services, {
          method: "session.create",
          parameters: {
            commandId: `command_${executor}`,
            executor,
            expectedRevision: "0",
            workspaceId: "workspace_01",
          },
        }).pipe(Effect.flip);

      expect(yield* create("codex-cli")).toMatchObject({
        code: "command_not_implemented",
        message: unapproved,
      });
      expect(yield* create("claude-code")).toMatchObject({
        message: "Claude Code Sessions are not enabled on this node.",
      });
      const raw = new DatabaseSync(paths.databasePath);
      expect(
        raw.prepare("SELECT count(*) AS sessions FROM sessions").get(),
      ).toEqual({ sessions: 0 });
      raw.close();
    }).pipe(Effect.scoped),
);
