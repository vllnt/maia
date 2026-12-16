import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { Cause, Deferred, Effect, Fiber, Option } from "effect";
import { TestClock } from "effect/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  makeConversationRuntimeService,
  type SessionConversation,
} from "../../harness/conversation/index.js";
import type {
  PiManagedRuntimeService,
  PiManagedSessionActivationInput,
} from "../../harness/pi-managed/index.js";
import { RepositoryInspector } from "../../project-workspace/repository/index.js";
import { projectWorkspaceRequestDigest } from "../../project-workspace/storage/index.js";
import { makeNodeRuntimeError } from "../../runtime/errors/index.js";
import type { ResolvedProfilePaths } from "../../runtime/index.js";
import {
  CurrentNodeSettings,
  defaultNodeSettings,
} from "../../settings/index.js";
import {
  nodeDatabaseInternals,
  type NodeDatabaseResource,
} from "../../storage/database/index.js";
import {
  migrationThirtyFourSql,
  migrationThirtyOneSql,
  sessionExecutorBindingsTableSql,
} from "../../storage/migrations/v030-v039/index.js";
import {
  migrationFortyEightSql,
  migrationFortyFourSql,
  migrationFortySevenSql,
  sessionExecutorBindingModelSql,
} from "../../storage/migrations/v040-v049/index.js";
import {
  migrationFiftyEightSql,
  migrationFiftyFiveSql,
  migrationFiftyFourSql,
  runtimeFailureColumnsSql,
} from "../../storage/migrations/v050-v059/index.js";
import {
  migrationSixtyNineSql,
  migrationSixtyTwoSql,
  runEventJournalMigration,
} from "../../storage/migrations/v060-v069/index.js";
import {
  migrationSeventyEightSql,
  migrationSeventyNineSql,
  migrationSeventySql,
  migrationSeventyThreeSql,
  migrationSeventyTwoSql,
} from "../../storage/migrations/v070-v079/index.js";
import { migrationEightySql } from "../../storage/migrations/v080-v089/index.js";
import { migrationOneHundredOneSql } from "../../storage/migrations/v100-v109/index.js";
import {
  migrationOneHundredTwentyEightSql,
  sessionWakeOnChildSettleColumnSql,
} from "../../storage/migrations/v120-v129/index.js";
import {
  migrationOneHundredFortyFourSql,
  migrationOneHundredFortyNineSql,
  migrationOneHundredFortyOneSql,
  migrationOneHundredFortySql,
} from "../../storage/migrations/v140-v149/index.js";
import { migrationOneHundredFiftyThreeSql } from "../../storage/migrations/v150-v159/index.js";
import {
  seedSessionTestPrimaryCheckout,
  seedTriggersTableSql,
} from "../../testing/database.js";
import {
  addSessionActivityColumnsSql,
  addSessionBindingSequenceSql,
  addSessionExecutorSettingsSql,
  addSessionStatusColumnsSql,
  downgradeLegacyJournal,
  dropEventRowStateSql,
  dropHostAuthoritySql,
  dropProjectArchivedAtSql,
  dropRuntimeFailureColumnsSql,
  dropSessionArchivedAtSql,
  dropSessionBindingSequenceSql,
  dropSessionExecutorSettingsSql,
  dropSessionLabelsSql,
  dropSessionPinnedAtSql,
  dropSessionStartDirectoryColumnSql,
  dropSessionStatusSql,
  dropSessionTitleColumnSql,
  dropSessionUsageLimitSql,
  dropSessionWakeOptInSql,
  dropTurnUsageRecordSql,
} from "../../testing/legacy-session.js";
import {
  sessionCreateRequestDigest,
  sessionLifecycleRequestDigest,
  sessionStartRequestDigest,
} from "../storage/record/index.js";
import {
  turnInterruptRequestDigest,
  turnSendRequestDigest,
} from "../turn/storage/index.js";

import {
  reconcileSessionActivations,
  scheduleNewSessionActivation,
} from "./activation.js";
import {
  endStoppedSessionRuntime,
  executeSessionRequest,
  startSessionRequest,
} from "./requests.js";

const actorId = "actor_local_user";

type ReadySession = {
  readonly sessionId: string;
};

const makePaths = async (): Promise<ResolvedProfilePaths> => {
  const root = await mkdtemp(join(tmpdir(), "maia-activation-application-"));
  return {
    connectionDescriptorPath: join(root, "connection.json"),
    credentialPath: join(root, "auth.token"),
    databasePath: join(root, "maia.sqlite"),
    endpointAddress: join(root, "node.sock"),
    lockPath: join(root, "instance.lock"),
    observabilityPath: join(root, "events.ndjson"),
    profile: "test",
    runtimeDirectory: root,
    stateDirectory: root,
    transport: "unix",
  };
};

const registerWorkspace = async (
  database: NodeDatabaseResource,
): Promise<string> => {
  const parameters = {
    commandId: "command_activation_project",
    expectedRevision: "0" as const,
    name: "Activation",
    rootPath: "/repositories/activation",
  };
  const registered = await Effect.runPromise(
    database.registerProject({
      actorId,
      inspected: {
        branch: "main",
        dirty: false,
        gitCommonDirectory: "/repositories/activation/.git",
        gitCommonDirectoryIdentity: { device: 1n, inode: 2n },
        headRevision: "a".repeat(40),
        rootIdentity: { device: 1n, inode: 1n },
        rootPath: parameters.rootPath,
      },
      parameters,
      requestDigest: projectWorkspaceRequestDigest({
        method: "project.register",
        parameters,
      }),
      verifyRepositoryIdentity: Effect.void,
    }),
  );
  return registered.workspace.id;
};

const createReadySession = async (
  database: NodeDatabaseResource,
  workspaceId: string,
  suffix: string,
): Promise<ReadySession> => {
  const createParameters = {
    commandId: `command_activation_create_${suffix}`,
    expectedRevision: "0" as const,
    workspaceId,
  };
  const created = await Effect.runPromise(
    database.createSession({
      actorId,
      parameters: createParameters,
      requestDigest: sessionCreateRequestDigest(createParameters),
    }),
  );
  const startParameters = {
    commandId: `command_activation_start_${suffix}`,
    expectedRevision: "1" as const,
    sessionId: created.session.id,
  };
  await Effect.runPromise(
    database.startSession({
      actorId,
      parameters: startParameters,
      provider: {
        model: "openai-codex/gpt-5.5",
        poolId: "pool_default",
        providerId: "openai-codex",
      },
      requestDigest: sessionStartRequestDigest(startParameters),
    }),
  );
  await Effect.runPromise(
    database.claimQueuedSessionActivation(created.session.id),
  );
  await Effect.runPromise(
    database.completeSessionActivation({
      executableVersion: "0.147.0",
      runtimeSessionId: `runtime_session_${suffix}`,
      runtimeThreadId: `runtime_thread_${suffix}`,
      sessionId: created.session.id,
    }),
  );
  return { sessionId: created.session.id };
};

const createIdlePiSession = async (
  database: NodeDatabaseResource,
  workspaceId: string,
  suffix: string,
) => {
  const parameters = {
    commandId: `command_activation_create_pi_${suffix}`,
    expectedRevision: "0" as const,
    workspaceId,
  };
  return Effect.runPromise(
    database.createSession({
      actorId,
      parameters,
      requestDigest: sessionCreateRequestDigest(parameters),
    }),
  );
};

const queueTurn = async (
  database: NodeDatabaseResource,
  sessionId: string,
): Promise<string> => {
  const parameters = {
    commandId: "command_activation_queued_turn",
    expectedRevision: "3" as const,
    input: { text: "Remain queued during recovery.", type: "text" as const },
    sessionId,
  };
  const sent = await Effect.runPromise(
    database.sendTurn({
      actorId,
      parameters,
      requestDigest: turnSendRequestDigest(parameters),
    }),
  );
  return sent.turn.id;
};

const healthyInspector = RepositoryInspector.of({
  inspect: () => Effect.die("Repository inspection is not used in recovery."),
  revalidate: () => Effect.void,
});

const runtime = (paths: ResolvedProfilePaths) => ({
  maiaVersion: "0.0.0-test",
  runtimeDirectory: paths.runtimeDirectory,
});

let database: NodeDatabaseResource | undefined;
let paths: ResolvedProfilePaths | undefined;

afterEach(async () => {
  if (database !== undefined) await Effect.runPromise(database.release);
  if (paths !== undefined) {
    await rm(paths.stateDirectory, { force: true, recursive: true });
  }
  database = undefined;
  paths = undefined;
});

beforeEach(async () => {
  paths = await makePaths();
  database = await Effect.runPromise(
    nodeDatabaseInternals.acquireAtVersion(
      paths,
      nodeDatabaseInternals.latestSchemaVersion,
    ),
  );
});

describe("session start provider selection", () => {
  it("rejects an unavailable default provider before start persistence", async () => {
    if (database === undefined || paths === undefined) throw new Error("setup");
    const activeDatabase = database;
    const workspaceId = await registerWorkspace(activeDatabase);
    const created = await createIdlePiSession(
      activeDatabase,
      workspaceId,
      "unavailable",
    );
    const parameters = {
      commandId: "command_request_start_pi_unavailable",
      expectedRevision: "1" as const,
      sessionId: created.session.id,
    };
    const pi: PiManagedRuntimeService = {
      activateSession: () => Effect.die("Unavailable provider was activated."),
      interruptRunningTurn: () => Effect.die("No turn is live."),
      wakeSession: () => Effect.void,
    };

    await expect(
      Effect.runPromise(
        executeSessionRequest(
          {
            database: activeDatabase,
            inspector: healthyInspector,
            pi,
            providerPools: {
              list: Effect.succeed({
                method: "provider.pool.list",
                pools: [
                  {
                    availableCredentialCount: 0,
                    credentialCount: 1,
                    default: true,
                    model: "openai-codex/gpt-5.5",
                    poolId: "pool_default",
                    providerId: "openai-codex",
                  },
                ],
                releaseQualified: false,
                schemaVersion: "maia.provider/v1",
              }),
            },
            runtime: runtime(paths),
          },
          { method: "session.start", parameters },
        ),
      ),
    ).rejects.toMatchObject({ code: "saturated" });
    await expect(
      Effect.runPromise(activeDatabase.showSession(created.session.id)),
    ).resolves.toMatchObject({
      session: { revision: "1", state: "idle" },
    });
  });

  it("refuses to start preserved legacy Codex rows through the fixed-Pi API", async () => {
    if (database === undefined || paths === undefined) throw new Error("setup");
    const activeDatabase = database;
    const workspaceId = await registerWorkspace(activeDatabase);
    const created = await createIdlePiSession(
      activeDatabase,
      workspaceId,
      "legacy_codex",
    );
    const guardedDatabase: NodeDatabaseResource = {
      ...activeDatabase,
      readSessionIdentity: () =>
        Effect.succeed({ profile: "codex", runtime: "codex" }),
      startSession: () => Effect.die("Legacy Codex start was persisted."),
    };
    const parameters = {
      commandId: "command_request_start_legacy_codex",
      expectedRevision: "1" as const,
      sessionId: created.session.id,
    };

    await expect(
      Effect.runPromise(
        executeSessionRequest(
          {
            database: guardedDatabase,
            inspector: healthyInspector,
            pi: {
              activateSession: () =>
                Effect.die("Legacy Codex row reached managed Pi."),
              interruptRunningTurn: () => Effect.die("No turn is live."),
              wakeSession: () => Effect.void,
            },
            providerPools: {
              list: Effect.die("Legacy Codex row reached provider selection."),
            },
            runtime: runtime(paths),
          },
          { method: "session.start", parameters },
        ),
      ),
    ).rejects.toMatchObject({ code: "command_not_implemented" });
    await expect(
      Effect.runPromise(activeDatabase.showSession(created.session.id)),
    ).resolves.toMatchObject({
      session: { revision: "1", state: "idle" },
    });
  });

  it("selects and persists exactly one default provider before Pi launch", async () => {
    if (database === undefined || paths === undefined) throw new Error("setup");
    const activeDatabase = database;
    const workspaceId = await registerWorkspace(activeDatabase);
    const createParameters = {
      commandId: "command_request_create_pi_managed",
      expectedRevision: "0" as const,
      workspaceId,
    };
    const created = await Effect.runPromise(
      activeDatabase.createSession({
        actorId,
        parameters: createParameters,
        requestDigest: sessionCreateRequestDigest(createParameters),
      }),
    );
    const captured: Parameters<
      PiManagedRuntimeService["activateSession"]
    >[0][] = [];
    const pi: PiManagedRuntimeService = {
      activateSession: (input) => {
        captured.push(input);
        return input.onStarted({
          executableVersion: "managed-pi-worker/1",
          runtimeSessionId: input.sessionId,
          runtimeThreadId: input.sessionId,
        });
      },
      interruptRunningTurn: () => Effect.die("No turn is live."),
      wakeSession: () => Effect.void,
    };
    const parameters = {
      commandId: "command_request_start_pi_managed",
      expectedRevision: "1" as const,
      sessionId: created.session.id,
    };

    await Effect.runPromise(
      executeSessionRequest(
        {
          database: activeDatabase,
          inspector: healthyInspector,
          pi,
          providerPools: {
            list: Effect.succeed({
              method: "provider.pool.list",
              pools: [
                {
                  availableCredentialCount: 2,
                  credentialCount: 2,
                  default: true,
                  model: "openai-codex/gpt-5.5",
                  poolId: "pool_default",
                  providerId: "openai-codex",
                },
                {
                  availableCredentialCount: 1,
                  credentialCount: 1,
                  default: false,
                  model: "other/model",
                  poolId: "pool_other",
                  providerId: "other",
                },
              ],
              releaseQualified: false,
              schemaVersion: "maia.provider/v1",
            }),
          },
          runtime: runtime(paths),
        },
        { method: "session.start", parameters },
      ),
    );

    expect(captured).toHaveLength(1);
    expect(captured[0]?.turnContext?.map(({ name }) => name)).toEqual([
      "project-instructions",
      "project-knowledge",
      "operator-profile",
      "goal",
    ]);
    expect(captured[0]?.provider).toEqual({
      model: "openai-codex/gpt-5.5",
      poolId: "pool_default",
      providerId: "openai-codex",
    });
    await expect(
      Effect.runPromise(activeDatabase.listSessionActivations("ready", 8)),
    ).resolves.toContainEqual(
      expect.objectContaining({ provider: captured[0]?.provider }),
    );
  });
});

describe("session activation application recovery", () => {
  it("terminalizes preserved legacy Codex activation rows without dispatch", async () => {
    if (database === undefined || paths === undefined) throw new Error("setup");
    await Effect.runPromise(database.release);
    database = undefined;
    await rm(paths.stateDirectory, { force: true, recursive: true });
    paths = await makePaths();
    database = await Effect.runPromise(
      nodeDatabaseInternals.acquireAtVersion(paths, 28),
    );
    const databasePath = paths.databasePath;
    const workspaceId = "workspace_legacy_recovery";
    await Effect.runPromise(
      Effect.sync(() => {
        const fixtureSchema = new DatabaseSync(databasePath);
        try {
          fixtureSchema.exec("BEGIN IMMEDIATE");
          runEventJournalMigration(fixtureSchema, migrationSixtyNineSql);
          fixtureSchema.exec("COMMIT");
          expect(fixtureSchema.prepare("PRAGMA user_version").get()).toEqual({
            ["user_version"]: 28,
          });
          // Seed the historical shape, not the current registration writer:
          // that writer requires the v35 container relation.
          fixtureSchema.exec(`
            INSERT INTO projects(project_id, name, revision, created_at, updated_at)
            VALUES ('project_01', 'Legacy', 1,
              '2026-08-10T08:00:00.000Z', '2026-08-10T08:00:00.000Z');
            INSERT INTO workspaces(workspace_id, project_id, name, kind, state,
              revision, created_at, updated_at)
            VALUES ('${workspaceId}', 'project_01', 'main',
              'local-main', 'ready', 1,
              '2026-08-10T08:00:00.000Z', '2026-08-10T08:00:00.000Z');
          `);
          seedSessionTestPrimaryCheckout(fixtureSchema, {
            path: "/repositories/activation",
            workspaceId,
          });
          // Current readers require this relation while seeding pre-v29 identities.
          fixtureSchema.exec(
            migrationThirtyOneSql +
              migrationThirtyFourSql +
              sessionExecutorBindingsTableSql +
              sessionExecutorBindingModelSql +
              migrationSixtyTwoSql +
              migrationSeventySql +
              migrationFortyFourSql +
              migrationFortySevenSql +
              migrationFortyEightSql +
              migrationFiftyFiveSql +
              runtimeFailureColumnsSql +
              migrationFiftyEightSql +
              migrationSeventyTwoSql +
              migrationSeventyThreeSql +
              migrationFiftyFourSql +
              addSessionActivityColumnsSql +
              migrationSeventyEightSql +
              migrationSeventyNineSql +
              migrationEightySql +
              addSessionStatusColumnsSql +
              migrationOneHundredOneSql +
              sessionWakeOnChildSettleColumnSql +
              migrationOneHundredTwentyEightSql +
              addSessionExecutorSettingsSql +
              migrationOneHundredFortySql +
              migrationOneHundredFortyOneSql +
              migrationOneHundredFortyFourSql +
              migrationOneHundredFortyNineSql +
              seedTriggersTableSql +
              migrationOneHundredFiftyThreeSql +
              addSessionBindingSequenceSql,
          );
        } finally {
          fixtureSchema.close();
        }
      }),
    );
    const activeDatabase = database;
    const created = await createIdlePiSession(
      activeDatabase,
      workspaceId,
      "legacy_recovery",
    );
    const startParameters = {
      commandId: "command_activation_start_legacy_recovery",
      expectedRevision: "1" as const,
      sessionId: created.session.id,
    };
    await Effect.runPromise(
      activeDatabase.startSession({
        actorId,
        parameters: startParameters,
        provider: {
          model: "openai-codex/gpt-5.5",
          poolId: "pool_default",
          providerId: "openai-codex",
        },
        requestDigest: sessionStartRequestDigest(startParameters),
      }),
    );
    await Effect.runPromise(activeDatabase.release);
    database = undefined;
    await Effect.runPromise(downgradeLegacyJournal(paths.databasePath));
    const raw = new DatabaseSync(paths.databasePath);
    raw.exec(`
      DROP TABLE session_background_marks;
      ${dropTurnUsageRecordSql}
      ${dropSessionUsageLimitSql}
      DROP TABLE triggers;
      DROP TABLE session_agent_definitions;
      ${dropSessionBindingSequenceSql}
      DROP TABLE session_executor_bindings;
      DROP TABLE hold_previews;
      DROP TABLE hold_targets;
      DROP TABLE holds;
      DROP TABLE session_worktrees;
      DROP INDEX session_messages_sender_created;
      DROP TABLE project_guard_previews;
      DROP TABLE project_session_guards;
      DROP TABLE session_delegations;
      DROP TABLE session_lineage;
      DROP TABLE session_spawns;
      DROP TABLE session_credentials;
      DROP TABLE session_tool_selections;
      DROP TABLE mcp_server_previews;
      DROP TABLE mcp_servers;
      ${dropRuntimeFailureColumnsSql}
      ${dropSessionTitleColumnSql}
      ${dropSessionStartDirectoryColumnSql}
      ${dropEventRowStateSql}
      ${dropHostAuthoritySql}
      ${dropSessionLabelsSql}
      ${dropSessionStatusSql}
      ${dropSessionArchivedAtSql}
      ${dropSessionWakeOptInSql}
      ${dropSessionPinnedAtSql}
      ${dropSessionExecutorSettingsSql}
      ${dropProjectArchivedAtSql}
      PRAGMA foreign_keys = OFF;
      UPDATE sessions SET runtime = 'codex', profile = 'codex'
      WHERE session_id = '${created.session.id}';
      UPDATE session_runtime_activations
      SET runtime = 'codex', profile = 'codex', provider_pool_id = NULL,
        provider_id = NULL, model = NULL
      WHERE session_id = '${created.session.id}';
      PRAGMA foreign_keys = ON;
    `);
    raw.close();
    database = await Effect.runPromise(
      nodeDatabaseInternals.acquireAtVersion(
        paths,
        nodeDatabaseInternals.latestSchemaVersion,
      ),
    );
    await Effect.runPromise(
      reconcileSessionActivations({
        database,
        inspector: healthyInspector,
        runtime: runtime(paths),
      }),
    );

    await expect(
      Effect.runPromise(database.showSession(created.session.id)),
    ).resolves.toMatchObject({
      session: { revision: "3", state: "failed" },
    });
    const persistedDatabase = new DatabaseSync(paths.databasePath);
    const persisted = persistedDatabase
      .prepare(
        `SELECT runtime, profile, status FROM session_runtime_activations
         WHERE session_id = ?`,
      )
      .get(created.session.id);
    persistedDatabase.close();
    expect(persisted).toEqual({
      profile: "codex",
      runtime: "codex",
      status: "failed",
    });
  });

  it("forwards the durable Pi provider selection across restart recovery", async () => {
    if (database === undefined || paths === undefined) throw new Error("setup");
    const activeDatabase = database;
    const workspaceId = await registerWorkspace(activeDatabase);
    const createParameters = {
      commandId: "command_activation_create_pi_managed",
      expectedRevision: "0" as const,
      workspaceId,
    };
    const created = await Effect.runPromise(
      activeDatabase.createSession({
        actorId,
        parameters: createParameters,
        requestDigest: sessionCreateRequestDigest(createParameters),
      }),
    );
    const startParameters = {
      commandId: "command_activation_start_pi_managed",
      expectedRevision: "1" as const,
      sessionId: created.session.id,
    };
    const provider = {
      model: "openai-codex/gpt-5.5",
      poolId: "pool_durable",
      providerId: "openai-codex",
    } as const;
    await Effect.runPromise(
      activeDatabase.startSession({
        actorId,
        parameters: startParameters,
        provider,
        requestDigest: sessionStartRequestDigest(startParameters),
      }),
    );
    const activations: Parameters<
      PiManagedRuntimeService["activateSession"]
    >[0][] = [];
    const pi: PiManagedRuntimeService = {
      activateSession: (input) => {
        activations.push(input);
        return input.onStarted({
          executableVersion: "managed-pi-worker/1",
          runtimeSessionId: input.sessionId,
          runtimeThreadId: input.sessionId,
        });
      },
      interruptRunningTurn: () => Effect.die("No turn is live."),
      wakeSession: () => Effect.void,
    };
    const services = {
      database: activeDatabase,
      inspector: healthyInspector,
      pi,
      runtime: runtime(paths),
    };

    await Effect.runPromise(
      scheduleNewSessionActivation(services, created.session.id),
    );
    await Effect.runPromise(reconcileSessionActivations(services));

    expect(activations).toHaveLength(2);
    expect(activations.map(({ provider: selected }) => selected)).toEqual([
      provider,
      provider,
    ]);
    expect(activations.map(({ request }) => request)).toEqual([
      { kind: "start" },
      {
        empty: true,
        kind: "resume",
        runtimeSessionId: created.session.id,
        runtimeThreadId: created.session.id,
      },
    ]);
  });

  it("keeps managed Pi turn dispatch independent of legacy authority", async () => {
    if (database === undefined || paths === undefined) throw new Error("setup");
    const activeDatabase = database;
    const activePaths = paths;
    const workspaceId = await registerWorkspace(activeDatabase);
    const createParameters = {
      commandId: "command_activation_create_gated",
      expectedRevision: "0" as const,
      workspaceId,
    };
    const created = await Effect.runPromise(
      activeDatabase.createSession({
        actorId,
        parameters: createParameters,
        requestDigest: sessionCreateRequestDigest(createParameters),
      }),
    );
    const startParameters = {
      commandId: "command_activation_start_gated",
      expectedRevision: "1" as const,
      sessionId: created.session.id,
    };
    await Effect.runPromise(
      activeDatabase.startSession({
        actorId,
        parameters: startParameters,
        provider: {
          model: "openai-codex/gpt-5.5",
          poolId: "pool_default",
          providerId: "openai-codex",
        },
        requestDigest: sessionStartRequestDigest(startParameters),
      }),
    );

    let databaseClaimCalls = 0;
    let candidateTurnClaims = 0;
    const activationKinds: string[] = [];
    const guardedDatabase: NodeDatabaseResource = {
      ...activeDatabase,
      claimNextQueuedTurn: (sessionId) => {
        databaseClaimCalls += 1;
        return activeDatabase.claimNextQueuedTurn(sessionId);
      },
    };
    const pi: PiManagedRuntimeService = {
      activateSession: (input) =>
        Effect.gen(function* () {
          activationKinds.push(input.request.kind);
          yield* input.onStarted({
            executableVersion: "managed-pi-worker/1",
            runtimeSessionId: `runtime_session_${input.sessionId}`,
            runtimeThreadId: `runtime_thread_${input.sessionId}`,
          });
          const turn = yield* input.turns.claimNext();
          if (turn !== undefined) candidateTurnClaims += 1;
        }),
      interruptRunningTurn: () => Effect.die("No turn is live."),
      wakeSession: () => Effect.void,
    };
    const ordinaryServices = {
      database: guardedDatabase,
      inspector: healthyInspector,
      pi,
      runtime: runtime(activePaths),
    };

    await Effect.runPromise(
      scheduleNewSessionActivation(ordinaryServices, created.session.id),
    );
    const queuedTurnId = await queueTurn(activeDatabase, created.session.id);
    // This test is about dispatch authority: a cut turn must stay cut.
    const reconcile = reconcileSessionActivations(ordinaryServices).pipe(
      Effect.provideService(CurrentNodeSettings, {
        ...defaultNodeSettings,
        autoResumeLimit: 0,
      }),
    );
    await Effect.runPromise(reconcile);
    await Effect.runPromise(reconcile);

    expect(activationKinds).toEqual(["start", "resume", "resume"]);
    expect(databaseClaimCalls).toBe(3);
    expect(candidateTurnClaims).toBe(1);
    await expect(
      Effect.runPromise(activeDatabase.showTurn(queuedTurnId)),
    ).resolves.toMatchObject({ turn: { state: "outcome-unknown" } });
  });

  it("records why a recovering Session stopped retrying and clears it when the next start tries again", async () => {
    if (database === undefined || paths === undefined) throw new Error("setup");
    const workspaceId = await registerWorkspace(database);
    const stuck = await createReadySession(database, workspaceId, "stuck");
    const [node, profile] = [database, paths];
    let exhaust = true;
    const pi: PiManagedRuntimeService = {
      activateSession: (input) =>
        exhaust && input.onExhausted !== undefined
          ? input.onExhausted(
              makeNodeRuntimeError(
                "frame_too_large",
                "The Codex output exceeded its bound.",
              ),
            )
          : Effect.fail(
              makeNodeRuntimeError("transport_failed", "Still unavailable."),
            ),
      interruptRunningTurn: () => Effect.die("No turn is live."),
      wakeSession: () => Effect.void,
    };
    const reconcile = () =>
      Effect.runPromise(
        reconcileSessionActivations({
          database: node,
          inspector: healthyInspector,
          pi,
          runtime: runtime(profile),
        }),
      );
    const show = async () => {
      const { session } = await Effect.runPromise(
        node.showSession(stuck.sessionId),
      );
      return session;
    };

    await reconcile();
    expect(await show()).toMatchObject({
      recovery: {
        code: "recovery_exhausted",
        message: expect.stringMatching(
          new RegExp(
            `the last failed with frame_too_large\\. Run: maia session resume ${stuck.sessionId}$`,
            "u",
          ),
        ),
      },
      state: "recovering",
    });

    // The Node starts again: a try begins, so no reason stands while it runs.
    exhaust = false;
    await reconcile();
    expect(await show()).not.toHaveProperty("recovery");
  });

  it("reopens a Session no turn reached as a new conversation, and keeps one a turn reached", async () => {
    if (database === undefined || paths === undefined) throw new Error("setup");
    const node = database;
    const workspaceId = await registerWorkspace(node);
    const idle = await createReadySession(node, workspaceId, "idle");
    const used = await createReadySession(node, workspaceId, "used");
    const ran = await queueTurn(node, used.sessionId);
    await Effect.runPromise(node.claimNextQueuedTurn(used.sessionId));
    await Effect.runPromise(
      node.markTurnRunning({ runtimeTurnId: "runtime_turn_used", turnId: ran }),
    );
    const requests = new Map<string, unknown>();
    const pi: PiManagedRuntimeService = {
      // The executor holds no conversation for the idle Session, so it opens
      // a new one under a new identity, as Codex's thread/start does.
      activateSession: (input) => {
        requests.set(input.sessionId, input.request);
        return input.sessionId === idle.sessionId
          ? input.onStarted({
              executableVersion: "0.147.0",
              runtimeSessionId: "runtime_session_reopened",
              runtimeThreadId: "runtime_thread_reopened",
            })
          : Effect.void;
      },
      interruptRunningTurn: () => Effect.die("No turn is live."),
      wakeSession: () => Effect.void,
    };

    await Effect.runPromise(
      reconcileSessionActivations({
        database: node,
        inspector: healthyInspector,
        pi,
        runtime: runtime(paths),
      }),
    );

    expect(requests.get(idle.sessionId)).toEqual({
      empty: true,
      kind: "resume",
      runtimeSessionId: "runtime_session_idle",
      runtimeThreadId: "runtime_thread_idle",
    });
    expect(requests.get(used.sessionId)).toEqual({
      kind: "resume",
      runtimeSessionId: "runtime_session_used",
      runtimeThreadId: "runtime_thread_used",
    });
    const { session } = await Effect.runPromise(
      node.showSession(idle.sessionId),
    );
    expect(session.state).toBe("running");
  });

  it("keeps a Session recovering after a transient scheduling failure and resumes the next session", async () => {
    if (database === undefined || paths === undefined) throw new Error("setup");
    const workspaceId = await registerWorkspace(database);
    const failing = await createReadySession(database, workspaceId, "failing");
    const healthy = await createReadySession(database, workspaceId, "healthy");
    const queuedTurnId = await queueTurn(database, failing.sessionId);
    const scheduled: string[] = [];
    const pi: PiManagedRuntimeService = {
      activateSession: (input) => {
        scheduled.push(input.sessionId);
        if (input.sessionId === failing.sessionId) {
          return Effect.fail(
            makeNodeRuntimeError(
              "transport_failed",
              "The recovered runtime could not be scheduled.",
            ),
          );
        }
        return input.onStarted({
          executableVersion: "managed-pi-worker/1",
          runtimeSessionId: "runtime_session_healthy",
          runtimeThreadId: "runtime_thread_healthy",
        });
      },
      interruptRunningTurn: () => Effect.die("No turn is live."),
      wakeSession: () => Effect.void,
    };

    await Effect.runPromise(
      reconcileSessionActivations({
        database,
        inspector: healthyInspector,
        pi,
        runtime: runtime(paths),
      }),
    );

    const failedSession = await Effect.runPromise(
      database.showSession(failing.sessionId),
    );
    const failedTurn = await Effect.runPromise(database.showTurn(queuedTurnId));
    const resumedSession = await Effect.runPromise(
      database.showSession(healthy.sessionId),
    );
    expect(scheduled).toEqual([failing.sessionId, healthy.sessionId]);
    // The transient failure leaves the Session recovering with its queue.
    expect(failedSession.session).toMatchObject({ state: "recovering" });
    expect(failedTurn.turn.state).toBe("queued");
    expect(resumedSession.session).toMatchObject({
      revision: "5",
      state: "running",
    });
  });

  it("refuses to launch a recovered Session whose checkout was replaced", async () => {
    if (database === undefined || paths === undefined) throw new Error("setup");
    const workspaceId = await registerWorkspace(database);
    const replaced = await createReadySession(database, workspaceId, "swap");
    const queuedTurnId = await queueTurn(database, replaced.sessionId);
    const scheduled: string[] = [];
    const pi: PiManagedRuntimeService = {
      activateSession: (input) => {
        scheduled.push(input.sessionId);
        return Effect.void;
      },
      interruptRunningTurn: () => Effect.die("No turn is live."),
      wakeSession: () => Effect.void,
    };
    const inspector = RepositoryInspector.of({
      inspect: healthyInspector.inspect,
      revalidate: () =>
        Effect.fail(
          makeNodeRuntimeError(
            "repository_invalid",
            "The checkout was replaced.",
          ),
        ),
    });

    await Effect.runPromise(
      reconcileSessionActivations({
        database,
        inspector,
        pi,
        runtime: runtime(paths),
      }),
    );

    const failedSession = await Effect.runPromise(
      database.showSession(replaced.sessionId),
    );
    const failedTurn = await Effect.runPromise(database.showTurn(queuedTurnId));
    expect(scheduled).toEqual([]);
    expect(failedSession.session.state).toBe("failed");
    expect(failedTurn.turn.state).toBe("failed");
  });

  it("leaves a resumed Session alone when the repository check of its replaced attempt fails", async () => {
    if (database === undefined || paths === undefined) throw new Error("setup");
    const activeDatabase = database;
    const workspaceId = await registerWorkspace(activeDatabase);
    const replaced = await createReadySession(
      activeDatabase,
      workspaceId,
      "swapped",
    );
    const stopAndResume = Effect.gen(function* () {
      const first = yield* activeDatabase.showSession(replaced.sessionId);
      const stop = {
        commandId: "command_swapped_stop",
        expectedRevision: first.session.revision,
        sessionId: replaced.sessionId,
      };
      yield* activeDatabase.stopSession({
        actorId,
        parameters: stop,
        requestDigest: sessionLifecycleRequestDigest("session.stop", stop),
      });
      const stopped = yield* activeDatabase.showSession(replaced.sessionId);
      const resume = {
        commandId: "command_swapped_resume",
        expectedRevision: stopped.session.revision,
        sessionId: replaced.sessionId,
      };
      yield* activeDatabase.resumeSession({
        actorId,
        parameters: resume,
        requestDigest: sessionLifecycleRequestDigest("session.resume", resume),
      });
    });
    const inspector = RepositoryInspector.of({
      inspect: healthyInspector.inspect,
      revalidate: () =>
        stopAndResume.pipe(
          Effect.andThen(
            Effect.fail(
              makeNodeRuntimeError(
                "repository_invalid",
                "The checkout was replaced.",
              ),
            ),
          ),
        ),
    });
    const pi: PiManagedRuntimeService = {
      activateSession: () => Effect.void,
      interruptRunningTurn: () => Effect.die("No turn is live."),
      wakeSession: () => Effect.void,
    };
    await Effect.runPromise(
      reconcileSessionActivations({
        database: activeDatabase,
        inspector,
        pi,
        runtime: runtime(paths),
      }),
    ).catch(() => "the stale attempt may report its failure");
    const after = await Effect.runPromise(
      activeDatabase.showSession(replaced.sessionId),
    );
    expect(after.session.state).not.toBe("failed");
  });

  it("tells the runtime a launch is withdrawn once a stop or archive ended the Session", async () => {
    if (database === undefined || paths === undefined) throw new Error("setup");
    const activeDatabase = database;
    const workspaceId = await registerWorkspace(activeDatabase);
    const recovered = await createReadySession(
      activeDatabase,
      workspaceId,
      "withdrawn",
    );
    const wanted: Effect.Effect<boolean, unknown>[] = [];
    const pi: PiManagedRuntimeService = {
      activateSession: (input) => {
        if (input.stillWanted !== undefined) wanted.push(input.stillWanted);
        return Effect.void;
      },
      interruptRunningTurn: () => Effect.die("No turn is live."),
      wakeSession: () => Effect.void,
    };
    await Effect.runPromise(
      reconcileSessionActivations({
        database: activeDatabase,
        inspector: healthyInspector,
        pi,
        runtime: runtime(paths),
      }),
    );
    expect(wanted).toHaveLength(1);
    const [stillWanted] = wanted;
    if (stillWanted === undefined) throw new Error("setup");
    expect(await Effect.runPromise(stillWanted)).toBe(true);
    const { session } = await Effect.runPromise(
      activeDatabase.showSession(recovered.sessionId),
    );
    const stop = {
      commandId: "command_withdrawn_stop",
      expectedRevision: session.revision,
      sessionId: recovered.sessionId,
    };
    await Effect.runPromise(
      activeDatabase.stopSession({
        actorId,
        parameters: stop,
        requestDigest: sessionLifecycleRequestDigest("session.stop", stop),
      }),
    );
    expect(await Effect.runPromise(stillWanted)).toBe(false);
  });

  it("opens no runtime for a launch an archive cancelled while it validated the repository", async () => {
    if (database === undefined || paths === undefined) throw new Error("setup");
    const activeDatabase = database;
    const workspaceId = await registerWorkspace(activeDatabase);
    const recovered = await createReadySession(
      activeDatabase,
      workspaceId,
      "validating",
    );
    const activePaths = paths;
    const opened: string[] = [];
    const pi: PiManagedRuntimeService = {
      activateSession: (input) =>
        Effect.sync(() => {
          opened.push(input.sessionId);
        }),
      interruptRunningTurn: () => Effect.die("No turn is live."),
      wakeSession: () => Effect.void,
    };
    await Effect.runPromise(
      Effect.gen(function* () {
        const entered = yield* Deferred.make<true>();
        const release = yield* Deferred.make<true>();
        const pausedInspector = RepositoryInspector.of({
          inspect: () => Effect.die("Repository inspection is not used."),
          revalidate: () =>
            Deferred.succeed(entered, true).pipe(
              Effect.andThen(Deferred.await(release)),
            ),
        });
        const launch = yield* Effect.forkChild(
          reconcileSessionActivations({
            database: activeDatabase,
            inspector: pausedInspector,
            pi,
            runtime: runtime(activePaths),
          }),
        );
        yield* Deferred.await(entered);
        const { session } = yield* activeDatabase.showSession(
          recovered.sessionId,
        );
        const stop = {
          commandId: "command_validating_stop",
          expectedRevision: session.revision,
          sessionId: recovered.sessionId,
        };
        yield* activeDatabase.stopSession({
          actorId,
          parameters: stop,
          requestDigest: sessionLifecycleRequestDigest("session.stop", stop),
        });
        yield* endStoppedSessionRuntime(
          { database: activeDatabase, pi },
          recovered.sessionId,
        );
        yield* Deferred.succeed(release, true);
        yield* Fiber.join(launch);
      }),
    );
    expect(opened).toEqual([]);
    const after = await Effect.runPromise(
      activeDatabase.showSession(recovered.sessionId),
    );
    expect(after.session.state).toBe("stopped");
  });

  it("keeps the launch of a newer activation when a stale stop retry ends the runtime", async () => {
    if (database === undefined || paths === undefined) throw new Error("setup");
    const activeDatabase = database;
    const workspaceId = await registerWorkspace(activeDatabase);
    const recovered = await createReadySession(
      activeDatabase,
      workspaceId,
      "validating",
    );
    const activePaths = paths;
    const opened: string[] = [];
    const pi: PiManagedRuntimeService = {
      activateSession: (input) =>
        Effect.sync(() => {
          opened.push(input.sessionId);
        }),
      interruptRunningTurn: () => Effect.die("No turn is live."),
      wakeSession: () => Effect.void,
    };
    await Effect.runPromise(
      Effect.gen(function* () {
        const entered = yield* Deferred.make<true>();
        const release = yield* Deferred.make<true>();
        const pausedInspector = RepositoryInspector.of({
          inspect: () => Effect.die("Repository inspection is not used."),
          revalidate: () =>
            Deferred.succeed(entered, true).pipe(
              Effect.andThen(Deferred.await(release)),
            ),
        });
        const launch = yield* Effect.forkChild(
          reconcileSessionActivations({
            database: activeDatabase,
            inspector: pausedInspector,
            pi,
            runtime: runtime(activePaths),
          }),
        );
        yield* Deferred.await(entered);
        yield* endStoppedSessionRuntime(
          { database: activeDatabase, pi },
          recovered.sessionId,
        );
        yield* Deferred.succeed(release, true);
        yield* Fiber.join(launch);
      }),
    );
    expect(opened).toEqual([recovered.sessionId]);
  });

  it("ends the launch and ignores the failure of an activation a stop and a resume replaced", async () => {
    if (database === undefined || paths === undefined) throw new Error("setup");
    const activeDatabase = database;
    const workspaceId = await registerWorkspace(activeDatabase);
    const recovered = await createReadySession(
      activeDatabase,
      workspaceId,
      "replaced",
    );
    const wanted: Effect.Effect<boolean, unknown>[] = [];
    const reports: ((
      reason: "activation_failed",
    ) => Effect.Effect<void, unknown>)[] = [];
    const pi: PiManagedRuntimeService = {
      activateSession: (input) => {
        reports.push((reason) => input.onFailed(reason));
        if (input.stillWanted !== undefined) wanted.push(input.stillWanted);
        return Effect.void;
      },
      interruptRunningTurn: () => Effect.die("No turn is live."),
      wakeSession: () => Effect.void,
    };
    await Effect.runPromise(
      reconcileSessionActivations({
        database: activeDatabase,
        inspector: healthyInspector,
        pi,
        runtime: runtime(paths),
      }),
    );
    const [staleReport] = reports;
    if (staleReport === undefined) throw new Error("setup");
    const first = await Effect.runPromise(
      activeDatabase.showSession(recovered.sessionId),
    );
    const stop = {
      commandId: "command_replaced_stop",
      expectedRevision: first.session.revision,
      sessionId: recovered.sessionId,
    };
    await Effect.runPromise(
      activeDatabase.stopSession({
        actorId,
        parameters: stop,
        requestDigest: sessionLifecycleRequestDigest("session.stop", stop),
      }),
    );
    const stopped = await Effect.runPromise(
      activeDatabase.showSession(recovered.sessionId),
    );
    const resume = {
      commandId: "command_replaced_resume",
      expectedRevision: stopped.session.revision,
      sessionId: recovered.sessionId,
    };
    await Effect.runPromise(
      activeDatabase.resumeSession({
        actorId,
        parameters: resume,
        requestDigest: sessionLifecycleRequestDigest("session.resume", resume),
      }),
    );
    const resumed = await Effect.runPromise(
      activeDatabase.showSession(recovered.sessionId),
    );
    const [staleWanted] = wanted;
    if (staleWanted === undefined) throw new Error("setup");
    expect(await Effect.runPromise(staleWanted)).toBe(false);
    await Effect.runPromise(staleReport("activation_failed"));
    const after = await Effect.runPromise(
      activeDatabase.showSession(recovered.sessionId),
    );
    expect(after.session.state).toBe(resumed.session.state);
    expect(after.session.state).not.toBe("failed");
    expect(after.session.revision).toBe(resumed.session.revision);
  });

  it("fails through the typed channel without scheduling a malformed persisted resume", async () => {
    if (database === undefined || paths === undefined) throw new Error("setup");
    const activeDatabase = database;
    const workspaceId = await registerWorkspace(activeDatabase);
    await createReadySession(activeDatabase, workspaceId, "corrupt");
    let scheduleResumeSessionCalls = 0;
    const pi: PiManagedRuntimeService = {
      activateSession: () => {
        scheduleResumeSessionCalls += 1;
        return Effect.void;
      },
      interruptRunningTurn: () => Effect.die("No turn is live."),
      wakeSession: () => Effect.void,
    };
    const corruptDatabase: NodeDatabaseResource = {
      ...activeDatabase,
      claimReadySessionRecovery: (sessionId) =>
        activeDatabase.claimReadySessionRecovery(sessionId).pipe(
          Effect.map((activation) => {
            if (activation === undefined) return activation;
            const {
              runtimeThreadId: persistedRuntimeThreadId,
              ...withoutRuntimeThreadId
            } = activation;
            expect(persistedRuntimeThreadId).toBeDefined();
            return withoutRuntimeThreadId;
          }),
        ),
    };

    const result = await Effect.runPromise(
      Effect.result(
        reconcileSessionActivations({
          database: corruptDatabase,
          inspector: healthyInspector,
          pi,
          runtime: runtime(paths),
        }),
      ),
    );

    expect(result._tag).toBe("Failure");
    if (result._tag === "Failure") {
      expect(result.failure).toMatchObject({ code: "storage_corrupt" });
    }
    expect(scheduleResumeSessionCalls).toBe(0);
  });

  it("propagates a recovery defect instead of terminalizing it", async () => {
    if (database === undefined || paths === undefined) throw new Error("setup");
    const workspaceId = await registerWorkspace(database);
    await createReadySession(database, workspaceId, "defective");
    await createReadySession(database, workspaceId, "later");
    const scheduled: string[] = [];
    const defect = new Error("The managed Pi runtime crashed.");
    const pi: PiManagedRuntimeService = {
      activateSession: (input) => {
        scheduled.push(input.sessionId);
        return Effect.die(defect);
      },
      interruptRunningTurn: () => Effect.die("No turn is live."),
      wakeSession: () => Effect.void,
    };

    const exit = await Effect.runPromise(
      Effect.exit(
        reconcileSessionActivations({
          database,
          inspector: healthyInspector,
          pi,
          runtime: runtime(paths),
        }),
      ),
    );

    expect(exit._tag).toBe("Failure");
    if (exit._tag === "Failure") {
      expect(Cause.hasDies(exit.cause)).toBe(true);
      expect(Cause.findDefect(exit.cause)).toMatchObject({
        _tag: "Success",
        success: defect,
      });
    }
    expect(scheduled).toEqual([expect.any(String)]);
  });
});

const sendTurns = (
  target: NodeDatabaseResource,
  sessionId: string,
  count: number,
) =>
  Effect.forEach(
    Array.from({ length: count }, (_, index) => index),
    (index) => {
      const parameters = {
        commandId: `command_handoff_${String(index)}`,
        expectedRevision: String(3 + index),
        input: { text: `Prompt ${String(index)}`, type: "text" as const },
        sessionId,
      };
      return target
        .sendTurn({
          actorId,
          parameters,
          requestDigest: turnSendRequestDigest(parameters),
        })
        .pipe(Effect.map(({ turn }) => turn.id));
    },
  );

/** Bounds a hung handoff in real time; the handoff itself runs on the test clock. */
const HANDOFF_HANG_GUARD_MS = 30_000;
/** The queue's handoff budget: from recovery through every completion. */
const HANDOFF_BUDGET = "100 millis";

describe("session activation turn handoff across a restart", () => {
  it(
    "hands the cut turn, which continues as itself, then 7 queued turns, to the resumed runtime once each, in send order, with no clock wait past 100 ms",
    { timeout: HANDOFF_HANG_GUARD_MS },
    async () => {
      if (database === undefined || paths === undefined)
        throw new Error("setup");
      const activePaths = paths;
      const workspaceId = await registerWorkspace(database);
      const { sessionId } = await createReadySession(
        database,
        workspaceId,
        "handoff",
      );
      const [running = "", ...queued] = await Effect.runPromise(
        sendTurns(database, sessionId, 8),
      );
      await Effect.runPromise(database.claimNextQueuedTurn(sessionId));
      await Effect.runPromise(
        database.markTurnRunning({
          runtimeTurnId: "runtime_turn_before_restart",
          turnId: running,
        }),
      );

      await Effect.runPromise(database.release);
      const reopened = await Effect.runPromise(
        nodeDatabaseInternals.acquireAtVersion(
          activePaths,
          nodeDatabaseInternals.latestSchemaVersion,
        ),
      );
      database = reopened;

      const events: string[] = [];
      const lastCompleted = await Effect.runPromise(Deferred.make<true>());
      const instrumented: NodeDatabaseResource = {
        ...reopened,
        completeTurn: (input) =>
          reopened.completeTurn(input).pipe(
            Effect.tap(() => {
              events.push(`completed:${input.turnId}`);
              return input.turnId === queued.at(-1)
                ? Deferred.succeed(lastCompleted, true)
                : Effect.void;
            }),
          ),
      };
      const conversation: SessionConversation = {
        binding: {
          runtimeSessionId: "runtime_session_handoff",
          runtimeThreadId: "runtime_thread_handoff",
        },
        failure: Effect.never,
        prompt: ({ requestId, turnId }) =>
          Effect.sync(() => {
            events.push(`dispatched:${turnId}`);
          }).pipe(
            Effect.as({
              requestId,
              settled: Effect.succeed({ responseText: "done" }),
            }),
          ),
      };

      const handoff = Effect.scoped(
        Effect.gen(function* () {
          const pi =
            yield* makeConversationRuntimeService<PiManagedSessionActivationInput>(
              {
                executableVersion: "0.0.0-test",
                openConversation: () => Effect.succeed(conversation),
                runtimeName: "handoff_test",
              },
              { requestIdFor: (turnId) => `handoff.${turnId}` },
            );
          yield* reconcileSessionActivations({
            database: instrumented,
            inspector: healthyInspector,
            pi,
            runtime: runtime(activePaths),
          });
          const settled = yield* Deferred.await(lastCompleted).pipe(
            Effect.timeoutOption(HANDOFF_BUDGET),
            Effect.forkChild,
          );
          yield* TestClock.adjust(HANDOFF_BUDGET);
          return yield* Fiber.join(settled);
        }),
      );
      const handedOff = await Effect.runPromise(
        handoff.pipe(Effect.provide(TestClock.layer())),
      );

      const states = await Effect.runPromise(
        Effect.forEach([running, ...queued], (turnId) =>
          reopened.showTurn(turnId).pipe(Effect.map(({ turn }) => turn.state)),
        ),
      );
      // The cut turn continues as itself, ahead of the queue.
      expect(Option.isSome(handedOff)).toBe(true);
      expect(events).toEqual(
        [running, ...queued].flatMap((turnId) => [
          `dispatched:${turnId}`,
          `completed:${turnId}`,
        ]),
      );
      expect(states).toEqual(["completed", ...queued.map(() => "completed")]);
    },
  );
});

describe("session activation runtime interrupt routing", () => {
  it("routes onInterrupted through turn-id settlement, then checkpoints the files, and preserves the turn barrier", async () => {
    if (database === undefined || paths === undefined) throw new Error("setup");
    const activeDatabase = database;
    const activePaths = paths;
    const workspaceId = await registerWorkspace(activeDatabase);
    const createParameters = {
      commandId: "command_activation_create_interrupt",
      expectedRevision: "0" as const,
      workspaceId,
    };
    const created = await Effect.runPromise(
      activeDatabase.createSession({
        actorId,
        parameters: createParameters,
        requestDigest: sessionCreateRequestDigest(createParameters),
      }),
    );
    const startParameters = {
      commandId: "command_activation_start_interrupt",
      expectedRevision: "1" as const,
      sessionId: created.session.id,
    };
    await Effect.runPromise(
      activeDatabase.startSession({
        actorId,
        parameters: startParameters,
        provider: {
          model: "openai-codex/gpt-5.5",
          poolId: "pool_default",
          providerId: "openai-codex",
        },
        requestDigest: sessionStartRequestDigest(startParameters),
      }),
    );

    const settlementCalls: string[] = [];
    const legacyInterruptCalls: string[] = [];
    const guardedDatabase: NodeDatabaseResource = {
      ...activeDatabase,
      interruptTurn: (turnId) => {
        legacyInterruptCalls.push(turnId);
        return activeDatabase.interruptTurn(turnId);
      },
      settleRuntimeTurnInterrupt: (turnId) => {
        settlementCalls.push(turnId);
        return activeDatabase.settleRuntimeTurnInterrupt(turnId);
      },
    };
    const checkpointCalls: string[] = [];
    let interruptCommandId: string | undefined;
    const pi: PiManagedRuntimeService = {
      activateSession: (input) =>
        Effect.gen(function* () {
          yield* input.onStarted({
            executableVersion: "managed-pi-worker/1",
            runtimeSessionId: "runtime_session_interrupt",
            runtimeThreadId: "runtime_thread_interrupt",
          });
          const shown = yield* activeDatabase.showSession(created.session.id);
          const sendParameters = {
            commandId: "command_activation_send_interrupt",
            expectedRevision: shown.session.revision,
            input: {
              text: "Interrupt from the runtime callback.",
              type: "text" as const,
            },
            sessionId: created.session.id,
          };
          const sent = yield* activeDatabase.sendTurn({
            actorId,
            parameters: sendParameters,
            requestDigest: turnSendRequestDigest(sendParameters),
          });
          yield* input.turns.claimNext();
          yield* activeDatabase.markTurnRunning({
            runtimeTurnId: "runtime_turn_interrupt",
            turnId: sent.turn.id,
          });
          const afterRunning = yield* activeDatabase.showSession(
            created.session.id,
          );
          const interruptParameters = {
            commandId: "command_activation_interrupt",
            expectedRevision: afterRunning.session.revision,
            turnId: sent.turn.id,
          };
          const prepared = yield* activeDatabase.prepareTurnInterrupt({
            actorId,
            parameters: interruptParameters,
            requestDigest: turnInterruptRequestDigest(interruptParameters),
          });
          interruptCommandId = prepared.receipt.commandId;
          yield* activeDatabase.claimPreparedTurnInterrupt(
            prepared.receipt.commandId,
          );
          yield* input.turns.onInterrupted(sent.turn.id);
        }),
      interruptRunningTurn: () => Effect.die("No native interrupt is used."),
      wakeSession: () => Effect.void,
    };

    await Effect.runPromise(
      scheduleNewSessionActivation(
        {
          database: guardedDatabase,
          inspector: healthyInspector,
          pi,
          runtime: runtime(activePaths),
          worktrees: {
            checkpoints: {
              exclusive: (sessionId, effect) =>
                Effect.sync(() => {
                  checkpointCalls.push(`${sessionId} claim`);
                }).pipe(Effect.andThen(effect)),
              turn: (sessionId, turnId) =>
                Effect.sync(() => {
                  checkpointCalls.push(
                    `${sessionId} ${turnId} after ${String(settlementCalls.length)}`,
                  );
                }),
            },
            prepare: () =>
              Effect.die("A reading Session prepares no worktree."),
          },
        },
        created.session.id,
      ),
    );

    expect(settlementCalls).toHaveLength(1);
    expect(checkpointCalls.at(0)).toBe(`${created.session.id} claim`);
    expect(checkpointCalls.filter((call) => !call.endsWith(" claim"))).toEqual([
      `${created.session.id} ${settlementCalls[0] ?? ""} after 1`,
    ]);
    expect(legacyInterruptCalls).toEqual([]);
    expect(interruptCommandId).toBeDefined();
    const command = await Effect.runPromise(
      activeDatabase.readTurnInterrupt(interruptCommandId ?? ""),
    );
    expect(command).toMatchObject({
      phase: "settled",
      turn: { state: "interrupted" },
    });
    await expect(
      Effect.runPromise(activeDatabase.showTurn(command.turn.id)),
    ).resolves.toMatchObject({ turn: { state: "interrupted" } });
  });

  it("records the principal that starts a Session, not the operator", async () => {
    if (database === undefined || paths === undefined) throw new Error("setup");
    const activeDatabase = database;
    const created = await createIdlePiSession(
      activeDatabase,
      await registerWorkspace(activeDatabase),
      "principal",
    );
    const parameters = {
      commandId: "command_start_as_routine",
      expectedRevision: "1" as const,
      sessionId: created.session.id,
    };
    const principal = "actor_routine_1";

    await Effect.runPromise(
      startSessionRequest(
        {
          database: activeDatabase,
          inspector: healthyInspector,
          pi: {
            activateSession: (input) =>
              input.onStarted({
                executableVersion: "managed-pi-worker/1",
                runtimeSessionId: input.sessionId,
                runtimeThreadId: input.sessionId,
              }),
            interruptRunningTurn: () => Effect.die("No turn is live."),
            wakeSession: () => Effect.void,
          },
          providerPools: {
            list: Effect.succeed({
              method: "provider.pool.list",
              pools: [
                {
                  availableCredentialCount: 1,
                  credentialCount: 1,
                  default: true,
                  model: "openai-codex/gpt-5.5",
                  poolId: "pool_default",
                  providerId: "openai-codex",
                },
              ],
              releaseQualified: false,
              schemaVersion: "maia.provider/v1",
            }),
          },
          runtime: runtime(paths),
        },
        { method: "session.start", parameters },
        principal,
      ),
    );

    const lookup = (actor: string) =>
      activeDatabase.findCommand({
        actorId: actor,
        commandId: parameters.commandId,
        method: "session.start",
        requestDigest: sessionStartRequestDigest(parameters),
      });
    expect(await Effect.runPromise(lookup(principal))).toMatchObject({
      actorId: principal,
    });
    // The receipt belongs to the principal, so the operator cannot claim it.
    expect(await Effect.runPromise(Effect.flip(lookup(actorId)))).toMatchObject(
      {
        message: "The command identifier was already used for different input.",
      },
    );
  });
});
