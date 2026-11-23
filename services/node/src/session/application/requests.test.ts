import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { it } from "@effect/vitest";
import type { AgentChange } from "@maiaos/protocol";
import {
  type AgentDefinition,
  encodeAgentDefinition,
} from "@maiaos/protocol/agent-definition";
import { Effect } from "effect";
import { expect } from "vitest";

import { AgentDefinitionResolver } from "../../agent/index.js";
import { requireExecutorHost } from "../../harness/sandbox-host/index.js";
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
  steerUnsupported,
  testExecutorRegistry,
} from "../../testing/executor-registry.js";
import {
  readDefinitionSnapshot,
  sessionStartRequestDigest,
} from "../storage/record/index.js";

import {
  reconcileSessionActivations,
  scheduleNewSessionActivation,
} from "./activation.js";
import {
  executeSessionRequest,
  type SessionRequestServices,
} from "./requests.js";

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
              ].forEach((table) => {
                expect(
                  db.prepare(`SELECT count(*) AS n FROM ${table}`).get(),
                ).toEqual({ n: 1 });
              });
              expect(
                db.prepare("SELECT count(*) AS n FROM domain_events").get(),
              ).toEqual({ n: 3 });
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
          ).toMatchObject(child.session);
          expect(
            (yield* database.listSessions({
              afterCursor: "0",
              limit: 10,
              projectId: "project_01",
            })).items,
          ).toContainEqual({
            ...child.session,
            activity: "idle",
            status: "idle",
          });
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
          ).toMatchObject(child.session);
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

const acquireTestNode = Effect.gen(function* () {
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
  return { database, paths, root };
});

const inspector = RepositoryInspector.of({
  inspect: () => Effect.die("unexpected inspection"),
  revalidate: () => Effect.die("unexpected revalidation"),
});

const reviewer = {
  accountableActorId: "actor_local_user",
  harness: "claude-code",
  instruction: "Review pull requests.",
  name: "Reviewer",
  placement: "local",
} as const;

/** Previews and confirms one Agent change as the local person. */
const changeAgent = (
  database: SessionRequestServices["database"],
  input: { readonly change: AgentChange; readonly commandId: string },
) =>
  Effect.gen(function* () {
    const { change, commandId } = input;
    const preview = yield* database.executeAgentsRequest("actor_local_user", {
      method: "agents.change.preview",
      parameters: { change, commandId },
    });
    if (preview.method !== "agents.change.preview")
      return yield* Effect.die("Expected a preview.");
    const { inputDigest, proof } = preview;
    const confirmed = yield* database.executeAgentsRequest("actor_local_user", {
      method: "agents.change.confirm",
      parameters: { change, commandId, inputDigest, proof },
    });
    if (confirmed.method !== "agents.change.confirm")
      return yield* Effect.die("Expected a confirmation.");
    return confirmed.agent;
  });

const seedAgentNode = (databasePath: string, withCodexConnection = false) => {
  const seeded = new DatabaseSync(databasePath);
  seedSessionTestWorkspace(seeded, {
    projectId: "project_01",
    revision: 1n,
    workspaceId: "workspace_01",
  });
  if (withCodexConnection)
    seeded
      .prepare(
        `INSERT INTO connections(connection_id, name, executor, config_root_kind,
          config_root_path, state, max_concurrent_sessions, revision, created_at, updated_at)
         VALUES ('connection_codex', 'connection-codex', 'codex-cli', 'maia-managed',
          '/private/connection_codex', 'enabled', 2, 1, ?, ?)`,
      )
      .run(sessionTestRecordedAt, sessionTestRecordedAt);
  seeded.close();
};

const sessionCount = (databasePath: string) => {
  const raw = new DatabaseSync(databasePath);
  const row = raw.prepare("SELECT count(*) AS sessions FROM sessions").get();
  raw.close();
  return row;
};

it.effect(
  "creation from an Agent refuses a harness this Node cannot launch and writes nothing",
  () =>
    Effect.gen(function* () {
      const { database, paths, root } = yield* acquireTestNode;
      seedAgentNode(paths.databasePath);
      const agent = yield* changeAgent(database, {
        change: { kind: "create", projectId: "project_01", spec: reviewer },
        commandId: "command_agent_create",
      });

      const refusal = yield* executeSessionRequest(
        {
          database,
          // This Node registers no executor.
          executors: testExecutorRegistry({}),
          inspector,
          runtime: { maiaVersion: "0.0.0", runtimeDirectory: root },
        },
        {
          method: "session.create",
          parameters: {
            agentId: agent.id,
            commandId: "command_session_agent",
            expectedRevision: "0",
            workspaceId: "workspace_01",
          },
        },
      ).pipe(Effect.flip);

      expect(refusal).toMatchObject({
        message: "The claude-code executor is not registered on this node.",
      });
      expect(sessionCount(paths.databasePath)).toEqual({ sessions: 0 });
    }).pipe(Effect.scoped),
);

it.effect(
  "creation from an Agent refuses a revision made after its executor was checked, and writes nothing",
  () =>
    Effect.gen(function* () {
      const { database, paths, root } = yield* acquireTestNode;
      seedAgentNode(paths.databasePath, true);
      const agent = yield* changeAgent(database, {
        change: { kind: "create", projectId: "project_01", spec: reviewer },
        commandId: "command_agent_create",
      });
      // Claude Code is the sole enabled harness; the Codex revision lands after its check.
      const claude = {
        activateSession: () => Effect.die("must not activate"),
        interruptRunningTurn: () => Effect.die("must not interrupt"),
        observeSessions: Effect.succeed([]),
        requireUsable: () =>
          Effect.asVoid(
            changeAgent(database, {
              change: {
                agentId: agent.id,
                expectedRevision: "1",
                kind: "revise",
                spec: { ...reviewer, harness: "codex-cli" },
              },
              commandId: "command_agent_revise",
            }),
          ),
        steerRunningTurn: steerUnsupported,
        stopSession: () => Effect.succeed(true),
        wakeSession: () => Effect.void,
      };

      const refusal = yield* executeSessionRequest(
        {
          database,
          executors: testExecutorRegistry({ ["claude-code"]: claude }),
          inspector,
          runtime: { maiaVersion: "0.0.0", runtimeDirectory: root },
        },
        {
          method: "session.create",
          parameters: {
            agentId: agent.id,
            commandId: "command_session_agent",
            expectedRevision: "0",
            workspaceId: "workspace_01",
          },
        },
      ).pipe(Effect.flip);

      expect(refusal).toMatchObject({
        code: "storage_conflict",
        message: expect.stringContaining("changed") as string,
      });
      expect(sessionCount(paths.databasePath)).toEqual({ sessions: 0 });
    }).pipe(Effect.scoped),
);

it.effect(
  "creation refuses an executor this Node cannot launch, with the fix, and writes nothing",
  () =>
    Effect.gen(function* () {
      const { database, paths, root } = yield* acquireTestNode;
      const unapproved =
        "Codex is not authorized on this node. Run 'maia integration plan codex' and 'apply'.";
      const services = {
        database,
        executors: testExecutorRegistry({
          ["codex-cli"]: {
            activateSession: () => Effect.die("must not activate"),
            interruptRunningTurn: () => Effect.die("must not interrupt"),
            observeSessions: Effect.succeed([]),
            requireUsable: () =>
              Effect.fail(
                makeNodeRuntimeError("command_not_implemented", unapproved),
              ),
            steerRunningTurn: steerUnsupported,
            stopSession: () => Effect.succeed(true),
            wakeSession: () => Effect.void,
          },
        }),
        inspector,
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
        message: "The claude-code executor is not registered on this node.",
      });
      const raw = new DatabaseSync(paths.databasePath);
      expect(
        raw.prepare("SELECT count(*) AS sessions FROM sessions").get(),
      ).toEqual({ sessions: 0 });
      raw.close();
    }).pipe(Effect.scoped),
);

it.effect(
  "creation asks the executor about the Session's access and refuses a host without its sandbox before writing",
  () =>
    Effect.gen(function* () {
      const { database, paths, root } = yield* acquireTestNode;
      const asked: string[] = [];
      // A Linux host with bubblewrap but no socat.
      const host = Effect.succeed({
        bubblewrap: "found",
        socat: "missing",
        userNamespaces: "allowed",
      } as const);
      const claude = {
        activateSession: () => Effect.die("must not activate"),
        interruptRunningTurn: () => Effect.die("must not interrupt"),
        observeSessions: Effect.succeed([]),
        requireUsable: (access: "host" | "read" | "write") => {
          asked.push(access);
          return access === "host"
            ? Effect.void
            : requireExecutorHost(host, "claude-code", access);
        },
        steerRunningTurn: steerUnsupported,
        stopSession: () => Effect.succeed(true),
        wakeSession: () => Effect.void,
      };
      const create = (worktree: boolean) =>
        executeSessionRequest(
          {
            database,
            executors: testExecutorRegistry({ ["claude-code"]: claude }),
            inspector,
            runtime: { maiaVersion: "0.0.0", runtimeDirectory: root },
          },
          {
            method: "session.create",
            parameters: {
              commandId: `command_claude_${String(worktree)}`,
              executor: "claude-code",
              expectedRevision: "0",
              workspaceId: "workspace_01",
              ...(worktree ? { worktree: { baseRef: "main" } } : {}),
            },
          },
        ).pipe(Effect.flip);

      expect(yield* create(true)).toMatchObject({
        code: "host_socat_missing",
        message: expect.stringContaining("install the socat package") as string,
      });
      // A reading Session runs no sandbox: the host check lets it through.
      expect((yield* create(false)).code).not.toMatch(/^host_/u);
      expect(asked).toEqual(["write", "read"]);
      expect(sessionCount(paths.databasePath)).toEqual({ sessions: 0 });
    }).pipe(Effect.scoped),
);
