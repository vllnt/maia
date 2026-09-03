import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Cause, Effect } from "effect";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { CodexRuntimeService } from "../../harness/codex/service.js";
import type { PiManagedRuntimeService } from "../../harness/pi-managed/service.js";
import { RepositoryInspector } from "../../project-workspace/repository/inspector.js";
import { projectWorkspaceRequestDigest } from "../../project-workspace/storage/request-digest.js";
import { makeNodeRuntimeError } from "../../runtime/errors.js";
import type { ResolvedProfilePaths } from "../../runtime/profile-paths.js";
import {
  nodeDatabaseInternals,
  type NodeDatabaseResource,
} from "../../storage/node-database.js";
import {
  sessionCreateRequestDigest,
  sessionStartRequestDigest,
} from "../storage/request-digest.js";
import { withTurnSourceCandidateTestAuthority } from "../turn/application/source-candidate-authority.js";
import {
  turnInterruptRequestDigest,
  turnSendRequestDigest,
} from "../turn/storage/request-digest.js";

import {
  reconcileSessionActivations,
  scheduleNewSessionActivation,
} from "./activation.js";
import { executeSessionRequest } from "./requests.js";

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
    runtime: "codex" as const,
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
    profile: "pi-rpc" as const,
    runtime: "pi" as const,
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
    const codex: CodexRuntimeService = {
      activateSession: () => Effect.die("Codex received Pi activation."),
      probe: () => Effect.die("Runtime probing is not used."),
      wakeSession: () => Effect.void,
    };

    await expect(
      Effect.runPromise(
        executeSessionRequest(
          {
            codex,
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

  it("selects and persists exactly one default provider before Pi launch", async () => {
    if (database === undefined || paths === undefined) throw new Error("setup");
    const activeDatabase = database;
    const workspaceId = await registerWorkspace(activeDatabase);
    const createParameters = {
      commandId: "command_request_create_pi_managed",
      expectedRevision: "0" as const,
      profile: "pi-rpc" as const,
      runtime: "pi" as const,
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
    const codex: CodexRuntimeService = {
      activateSession: () =>
        Effect.die("Codex must not receive Pi activation."),
      probe: () => Effect.die("Runtime probing is not used."),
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
          codex,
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
  it("forwards the durable Pi provider selection across restart recovery", async () => {
    if (database === undefined || paths === undefined) throw new Error("setup");
    const activeDatabase = database;
    const workspaceId = await registerWorkspace(activeDatabase);
    const createParameters = {
      commandId: "command_activation_create_pi_managed",
      expectedRevision: "0" as const,
      profile: "pi-rpc" as const,
      runtime: "pi" as const,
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
    const codex: CodexRuntimeService = {
      activateSession: () =>
        Effect.die("Codex must not receive Pi activation."),
      probe: () => Effect.die("Runtime probing is not used in recovery."),
      wakeSession: () => Effect.void,
    };
    const services = {
      codex,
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
        kind: "resume",
        runtimeSessionId: created.session.id,
        runtimeThreadId: created.session.id,
      },
    ]);
  });

  it("blocks queued-turn restart and session-start dispatch in ordinary composition", async () => {
    if (database === undefined || paths === undefined) throw new Error("setup");
    const activeDatabase = database;
    const activePaths = paths;
    const workspaceId = await registerWorkspace(activeDatabase);
    const createParameters = {
      commandId: "command_activation_create_gated",
      expectedRevision: "0" as const,
      runtime: "codex" as const,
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
    const codex: CodexRuntimeService = {
      activateSession: (input) =>
        Effect.gen(function* () {
          activationKinds.push(input.request.kind);
          yield* input.onStarted({
            executableVersion: "0.147.0",
            runtimeSessionId: `runtime_session_${input.sessionId}`,
            runtimeThreadId: `runtime_thread_${input.sessionId}`,
          });
          const turn = yield* input.turns.claimNext();
          if (turn !== undefined) candidateTurnClaims += 1;
        }),
      probe: () => Effect.die("Runtime probing is not used in recovery."),
      wakeSession: () => Effect.void,
    };
    const ordinaryServices = {
      codex,
      database: guardedDatabase,
      inspector: healthyInspector,
      runtime: runtime(activePaths),
    };

    await Effect.runPromise(
      scheduleNewSessionActivation(ordinaryServices, created.session.id),
    );
    const queuedTurnId = await queueTurn(activeDatabase, created.session.id);
    await Effect.runPromise(reconcileSessionActivations(ordinaryServices));
    await Effect.runPromise(
      reconcileSessionActivations({
        ...ordinaryServices,
        turnSourceCandidateTestAuthority: Symbol(
          "maia.node.turn-source-candidate.test-authority",
        ),
      }),
    );

    expect(activationKinds).toEqual(["start", "resume", "resume"]);
    expect(databaseClaimCalls).toBe(0);
    expect(candidateTurnClaims).toBe(0);
    await expect(
      Effect.runPromise(activeDatabase.showTurn(queuedTurnId)),
    ).resolves.toMatchObject({ turn: { state: "queued" } });

    await withTurnSourceCandidateTestAuthority((authority) =>
      Effect.runPromise(
        reconcileSessionActivations({
          ...ordinaryServices,
          turnSourceCandidateTestAuthority: authority,
        }),
      ),
    );
    expect(databaseClaimCalls).toBe(1);
    expect(candidateTurnClaims).toBe(1);
  });

  it("isolates an expected runtime scheduling failure and resumes the next session", async () => {
    if (database === undefined || paths === undefined) throw new Error("setup");
    const workspaceId = await registerWorkspace(database);
    const failing = await createReadySession(database, workspaceId, "failing");
    const healthy = await createReadySession(database, workspaceId, "healthy");
    const queuedTurnId = await queueTurn(database, failing.sessionId);
    const scheduled: string[] = [];
    const codex: CodexRuntimeService = {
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
          executableVersion: "0.147.0",
          runtimeSessionId: "runtime_session_healthy",
          runtimeThreadId: "runtime_thread_healthy",
        });
      },
      probe: () => Effect.die("Runtime probing is not used in recovery."),
      wakeSession: () => Effect.void,
    };

    await Effect.runPromise(
      reconcileSessionActivations({
        codex,
        database,
        inspector: healthyInspector,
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
    expect(failedSession.session).toMatchObject({
      revision: "7",
      state: "failed",
    });
    expect(failedTurn.turn).toMatchObject({
      failureReason: "runtime_failed",
      state: "failed",
    });
    expect(resumedSession.session).toMatchObject({
      revision: "5",
      state: "running",
    });
  });

  it("fails through the typed channel without scheduling a malformed persisted resume", async () => {
    if (database === undefined || paths === undefined) throw new Error("setup");
    const activeDatabase = database;
    const workspaceId = await registerWorkspace(activeDatabase);
    await createReadySession(activeDatabase, workspaceId, "corrupt");
    let scheduleResumeSessionCalls = 0;
    const codex: CodexRuntimeService = {
      activateSession: () => {
        scheduleResumeSessionCalls += 1;
        return Effect.void;
      },
      probe: () => Effect.die("Runtime probing is not used in recovery."),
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
          codex,
          database: corruptDatabase,
          inspector: healthyInspector,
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
    const defect = new Error("The repository inspector crashed.");
    const codex: CodexRuntimeService = {
      activateSession: (input) => {
        scheduled.push(input.sessionId);
        return Effect.void;
      },
      probe: () => Effect.die("Runtime probing is not used in recovery."),
      wakeSession: () => Effect.void,
    };
    const defectiveInspector = RepositoryInspector.of({
      inspect: () =>
        Effect.die("Repository inspection is not used in recovery."),
      revalidate: () => Effect.die(defect),
    });

    const exit = await Effect.runPromise(
      Effect.exit(
        reconcileSessionActivations({
          codex,
          database,
          inspector: defectiveInspector,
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
    expect(scheduled).toEqual([]);
  });
});

describe("session activation runtime interrupt routing", () => {
  it("routes onInterrupted through turn-id settlement and preserves the turn barrier", async () => {
    if (database === undefined || paths === undefined) throw new Error("setup");
    const activeDatabase = database;
    const activePaths = paths;
    const workspaceId = await registerWorkspace(activeDatabase);
    const createParameters = {
      commandId: "command_activation_create_interrupt",
      expectedRevision: "0" as const,
      runtime: "codex" as const,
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
    let interruptCommandId: string | undefined;
    const codex: CodexRuntimeService = {
      activateSession: (input) =>
        Effect.gen(function* () {
          yield* input.onStarted({
            executableVersion: "0.147.0",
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
          yield* activeDatabase.claimNextQueuedTurn(created.session.id);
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
      probe: () => Effect.die("Runtime probing is not used in routing."),
      wakeSession: () => Effect.void,
    };

    await Effect.runPromise(
      scheduleNewSessionActivation(
        {
          codex,
          database: guardedDatabase,
          inspector: healthyInspector,
          runtime: runtime(activePaths),
        },
        created.session.id,
      ),
    );

    expect(settlementCalls).toHaveLength(1);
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
});
