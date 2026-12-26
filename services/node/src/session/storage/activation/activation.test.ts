import type { DatabaseSync } from "node:sqlite";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { NodeRuntimeError } from "../../../runtime/errors/index.js";
import { MAX_SIGNED_SQLITE_INTEGER } from "../../../storage/journal/index.js";
import {
  makeSessionTestDatabase,
  seedSessionTestPrimaryCheckout,
  sessionTestRecordedAt,
} from "../../../testing/database/index.js";
import { createSession } from "../create/index.js";
import { listSessionEvents } from "../events/index.js";
import {
  readSession,
  sessionCreateRequestDigest,
  sessionStartRequestDigest,
} from "../record/index.js";

import {
  claimQueuedSessionActivation,
  claimReadySessionRecovery,
  completeSessionActivation,
  failSessionActivation,
  listSessionActivations,
  queueSessionRestart,
  readSessionStopRevision,
  setRecoveryExhausted,
  startSession as startStoredSession,
} from "./activation.js";
import { readSessionActivation } from "./record.js";

const actorId = "actor_local_user";

const readActivation = (database: DatabaseSync, sessionId: string) => {
  const activation = readSessionActivation(database, sessionId);
  if (activation === undefined)
    throw new Error("The test Session has no activation.");
  return activation;
};

/** The newest event through the public read path, which validates each stored payload. */
const lastEvent = (database: DatabaseSync, sessionId: string) => {
  const { items } = listSessionEvents(database, {
    afterSessionCursor: "0",
    limit: 32,
    sessionId,
  });
  const { eventType, payload } = items.at(-1) ?? {};
  return { payload, type: eventType };
};
const testProvider = {
  model: "openai-codex/gpt-5.5",
  poolId: "pool_default",
  providerId: "openai-codex",
} as const;
const startSession = (
  ...parameters: Parameters<typeof startStoredSession>
): ReturnType<typeof startStoredSession> =>
  startStoredSession(
    parameters[0],
    { provider: testProvider, ...parameters[1] },
    parameters[2],
  );

const seedSessionRevision = (
  database: DatabaseSync,
  sessionId: string,
  revision: bigint,
): void => {
  database
    .prepare("UPDATE sessions SET revision = ? WHERE session_id = ?")
    .run(revision, sessionId);
  database
    .prepare(
      `UPDATE aggregate_revisions SET revision = ?
       WHERE aggregate_type = 'session' AND aggregate_id = ?`,
    )
    .run(revision, sessionId);
};

const seedSaturatedSessionRevision = (
  database: DatabaseSync,
  sessionId: string,
): void => {
  seedSessionRevision(database, sessionId, MAX_SIGNED_SQLITE_INTEGER);
};

const expectSaturated = (run: () => unknown): void => {
  let failure: unknown;
  try {
    run();
  } catch (error) {
    failure = error;
  }
  expect(failure).toBeInstanceOf(NodeRuntimeError);
  expect(failure).toMatchObject({ code: "saturated" });
};

const sessionWriteSnapshot = (database: DatabaseSync, sessionId: string) =>
  database
    .prepare(
      `SELECT
        (SELECT CAST(revision AS TEXT) FROM sessions
          WHERE session_id = ?) AS revision,
        (SELECT state FROM sessions WHERE session_id = ?) AS state,
        (SELECT status FROM session_runtime_activations
          WHERE session_id = ?) AS activationStatus,
        (SELECT count(*) FROM command_receipts) AS receipts,
        (SELECT count(*) FROM domain_events) AS events,
        (SELECT activity FROM sessions WHERE session_id = ?) AS activity,
        (SELECT count(*) FROM domain_events
          WHERE aggregate_type = 'session-activity') AS activityEvents,
        (SELECT revision FROM aggregate_revisions
          WHERE aggregate_type = 'session-activity'
            AND aggregate_id = ?) AS head`,
    )
    .get(sessionId, sessionId, sessionId, sessionId, sessionId);

/** The announced activity changes of a Session, oldest first, as `from>to`. */
const activityTrail = (
  database: DatabaseSync,
  sessionId: string,
): readonly string[] =>
  database
    .prepare(
      `SELECT payload_json AS payloadJson FROM domain_events
       WHERE aggregate_type = 'session-activity' AND aggregate_id = ?
       ORDER BY aggregate_sequence`,
    )
    .all(sessionId)
    .map((row) => {
      const payload = JSON.parse(String(row.payloadJson)) as {
        from: null | string;
        to: string;
      };
      return `${String(payload.from)}>${payload.to}`;
    });

describe("session runtime activation", () => {
  let database: DatabaseSync;
  let sessionId: string;

  beforeEach(() => {
    database = makeSessionTestDatabase();
    seedSessionTestPrimaryCheckout(database, {
      path: "/workspace/project",
      workspaceId: "workspace_01",
    });
    const parameters = {
      commandId: "command_session_create",
      expectedRevision: "0",
      workspaceId: "workspace_01",
    } as const;
    sessionId = createSession(
      database,
      {
        actorId,
        parameters,
        requestDigest: sessionCreateRequestDigest(parameters),
      },
      sessionTestRecordedAt,
    ).session.id;
  });

  afterEach(() => {
    database.close();
  });

  it("reads the stop fence before any runtime activation exists", () => {
    expect(readSessionActivation(database, sessionId)).toBeUndefined();
    expect(readSessionStopRevision(database, sessionId)).toBe("0");
    database
      .prepare("UPDATE sessions SET stop_revision = 7 WHERE session_id = ?")
      .run(sessionId);
    expect(readSessionStopRevision(database, sessionId)).toBe("7");
    expect(
      readSessionStopRevision(database, "session_missing"),
    ).toBeUndefined();
  });

  it("queues a fresh start only for the same recovering generation", () => {
    const parameters = {
      commandId: "command_start",
      expectedRevision: "1",
      sessionId,
    };
    startSession(
      database,
      {
        actorId,
        parameters,
        requestDigest: sessionStartRequestDigest(parameters),
      },
      sessionTestRecordedAt,
    );
    claimQueuedSessionActivation(database, sessionId, sessionTestRecordedAt);
    completeSessionActivation(
      database,
      {
        executableVersion: "1.0.0",
        runtimeSessionId: "runtime_old",
        runtimeThreadId: "thread_old",
        sessionId,
      },
      sessionTestRecordedAt,
    );
    const recovery = claimReadySessionRecovery(
      database,
      sessionId,
      sessionTestRecordedAt,
    );
    if (recovery === undefined) throw new Error("Expected a recovery.");
    const before = sessionWriteSnapshot(database, sessionId);
    expect(
      queueSessionRestart(
        database,
        { ...recovery, stopRevision: "999" },
        sessionTestRecordedAt,
      ),
    ).toBe(false);
    expect(
      queueSessionRestart(
        database,
        { ...recovery, updatedAt: "2020-01-01T00:00:00.000Z" },
        sessionTestRecordedAt,
      ),
    ).toBe(false);
    expect(sessionWriteSnapshot(database, sessionId)).toEqual(before);
    expect(queueSessionRestart(database, recovery, sessionTestRecordedAt)).toBe(
      true,
    );
    const queued = readActivation(database, sessionId);
    expect(queued.status).toBe("queued");
    expect(queued.runtimeThreadId).toBeUndefined();
    expect(queued.runtimeSessionId).toBeUndefined();
    expect(queued.executableVersion).toBeUndefined();
    expect(readSession(database, sessionId).state).toBe("starting");
    expect(lastEvent(database, sessionId)).toEqual({
      payload: {},
      type: "session.start.requested",
    });
    const after = sessionWriteSnapshot(database, sessionId);
    expect(queueSessionRestart(database, recovery, sessionTestRecordedAt)).toBe(
      false,
    );
    expect(sessionWriteSnapshot(database, sessionId)).toEqual(after);
  });

  it("persists a replayable queued activation before external work", () => {
    const parameters = {
      commandId: "command_session_start",
      expectedRevision: "1",
      sessionId,
    } as const;
    const input = {
      actorId,
      parameters,
      requestDigest: sessionStartRequestDigest(parameters),
    };
    const started = startSession(database, input, sessionTestRecordedAt);
    const duplicate = startSession(database, input, sessionTestRecordedAt);

    expect(started).toMatchObject({
      delivery: "new",
      method: "session.start",
      session: { revision: "2", state: "starting" },
    });
    expect(duplicate).toEqual({ ...started, delivery: "duplicate" });
    expect(listSessionActivations(database, "queued", 8)).toEqual([
      expect.objectContaining({
        commandId: parameters.commandId,
        sessionId,
        status: "queued",
        workingDirectory: "/workspace/project",
      }),
    ]);
    expect(
      listSessionEvents(database, {
        afterSessionCursor: "0",
        limit: 8,
        sessionId,
      }).items.map(({ eventType, sessionCursor }) => ({
        eventType,
        sessionCursor,
      })),
    ).toEqual([
      { eventType: "session.created", sessionCursor: "1" },
      { eventType: "session.start.requested", sessionCursor: "2" },
    ]);
  });

  it.each([8, 12])(
    "refuses a start past capacity %i and records nothing",
    (cap) => {
      const create = (index: number): string => {
        const parameters = {
          commandId: `command_capacity_create_${String(index)}`,
          expectedRevision: "0",
          workspaceId: "workspace_01",
        } as const;
        return createSession(
          database,
          {
            actorId,
            parameters,
            requestDigest: sessionCreateRequestDigest(parameters),
          },
          sessionTestRecordedAt,
        ).session.id;
      };
      const start = (id: string, index: number) => {
        const parameters = {
          commandId: `command_capacity_start_${String(index)}`,
          expectedRevision: "1",
          sessionId: id,
        } as const;
        return startSession(
          database,
          {
            actorId,
            parameters,
            requestDigest: sessionStartRequestDigest(parameters),
            ...(cap === 8 ? {} : { maximumActiveSessions: cap }),
          },
          sessionTestRecordedAt,
        );
      };
      const ids = Array.from({ length: cap + 1 }, (_, index) => create(index));
      ids.slice(0, cap).forEach((id, index) => start(id, index));
      const [ninth] = ids.slice(cap);
      if (ninth === undefined) throw new Error("No ninth Session.");
      const before = sessionWriteSnapshot(database, ninth);
      expectSaturated(() => start(ninth, cap));
      expect(sessionWriteSnapshot(database, ninth)).toEqual(before);
    },
  );

  it("preserves the Pi RPC profile through activation and durable binding", () => {
    const createParameters = {
      commandId: "command_session_create_pi_rpc",
      expectedRevision: "0",
      workspaceId: "workspace_01",
    } as const;
    const piSessionId = createSession(
      database,
      {
        actorId,
        parameters: createParameters,
        requestDigest: sessionCreateRequestDigest(createParameters),
      },
      sessionTestRecordedAt,
    ).session.id;
    const startParameters = {
      commandId: "command_session_start_pi_rpc",
      expectedRevision: "1",
      sessionId: piSessionId,
    } as const;
    startSession(
      database,
      {
        actorId,
        parameters: startParameters,
        provider: {
          model: "openai-codex/gpt-5.5",
          poolId: "pool_default",
          providerId: "openai-codex",
        },
        requestDigest: sessionStartRequestDigest(startParameters),
      },
      sessionTestRecordedAt,
    );
    expect(
      claimQueuedSessionActivation(
        database,
        piSessionId,
        "2026-08-10T08:00:01.000Z",
      ),
    ).toMatchObject({
      profile: "pi-rpc",
      provider: {
        model: "openai-codex/gpt-5.5",
        poolId: "pool_default",
        providerId: "openai-codex",
      },
      runtime: "pi",
    });
    completeSessionActivation(
      database,
      {
        executableVersion: "0.84.2",
        runtimeSessionId: "native-pi-session",
        runtimeThreadId: "/private/maia/pi/sessions/native-pi-session.jsonl",
        sessionId: piSessionId,
      },
      "2026-08-10T08:00:02.000Z",
    );
    expect(listSessionActivations(database, "ready", 8)).toContainEqual(
      expect.objectContaining({
        profile: "pi-rpc",
        provider: {
          model: "openai-codex/gpt-5.5",
          poolId: "pool_default",
          providerId: "openai-codex",
        },
        runtime: "pi",
        runtimeSessionId: "native-pi-session",
        runtimeThreadId: "/private/maia/pi/sessions/native-pi-session.jsonl",
      }),
    );
    expect(
      listSessionEvents(database, {
        afterSessionCursor: "0",
        limit: 8,
        sessionId: piSessionId,
      }).items.map(({ eventType, payload }) => ({ eventType, payload })),
    ).toEqual([
      {
        eventType: "session.created",
        payload: {
          projectId: "project_01",
          workspaceId: "workspace_01",
          workspaceRevision: "2",
        },
      },
      {
        eventType: "session.start.requested",
        payload: {},
      },
      {
        eventType: "session.runtime.started",
        payload: { executableVersion: "0.84.2" },
      },
    ]);
  });

  it("rejects a saturated session-start revision before durable activation work", () => {
    seedSaturatedSessionRevision(database, sessionId);
    const before = sessionWriteSnapshot(database, sessionId);
    const parameters = {
      commandId: "command_session_start_saturated",
      expectedRevision: MAX_SIGNED_SQLITE_INTEGER.toString(),
      sessionId,
    } as const;
    expectSaturated(() =>
      startSession(
        database,
        {
          actorId,
          parameters,
          requestDigest: sessionStartRequestDigest(parameters),
        },
        sessionTestRecordedAt,
      ),
    );
    expect(sessionWriteSnapshot(database, sessionId)).toEqual(before);
  });

  it("advances session start to the signed maximum and replays it exactly", () => {
    const previousRevision = MAX_SIGNED_SQLITE_INTEGER - 1n;
    seedSessionRevision(database, sessionId, previousRevision);
    const parameters = {
      commandId: "command_session_start_maximum",
      expectedRevision: previousRevision.toString(),
      sessionId,
    } as const;
    const input = {
      actorId,
      parameters,
      requestDigest: sessionStartRequestDigest(parameters),
    };
    const started = startSession(database, input, sessionTestRecordedAt);
    const duplicate = startSession(database, input, sessionTestRecordedAt);
    expect(started).toMatchObject({
      delivery: "new",
      session: { revision: MAX_SIGNED_SQLITE_INTEGER.toString() },
    });
    expect(duplicate).toEqual({ ...started, delivery: "duplicate" });
    expect(sessionWriteSnapshot(database, sessionId)).toMatchObject({
      activationStatus: "queued",
      revision: MAX_SIGNED_SQLITE_INTEGER.toString(),
    });
  });

  it("claims and completes the activation with a private runtime mapping", () => {
    const parameters = {
      commandId: "command_session_start_ready",
      expectedRevision: "1",
      sessionId,
    } as const;
    startSession(
      database,
      {
        actorId,
        parameters,
        requestDigest: sessionStartRequestDigest(parameters),
      },
      sessionTestRecordedAt,
    );
    expect(
      claimQueuedSessionActivation(
        database,
        sessionId,
        "2026-08-10T08:00:01.000Z",
      ),
    ).toMatchObject({ status: "launching" });

    const session = completeSessionActivation(
      database,
      {
        executableVersion: "0.147.0",
        runtimeSessionId: "runtime_session_01",
        runtimeThreadId: "runtime_thread_01",
        sessionId,
      },
      "2026-08-10T08:00:02.000Z",
    );

    expect(session).toMatchObject({ revision: "3", state: "running" });
    expect(listSessionActivations(database, "ready", 8)).toEqual([
      expect.objectContaining({
        executableVersion: "0.147.0",
        runtimeSessionId: "runtime_session_01",
        runtimeThreadId: "runtime_thread_01",
        status: "ready",
      }),
    ]);
    expect(
      listSessionEvents(database, {
        afterSessionCursor: "2",
        limit: 8,
        sessionId,
      }).items,
    ).toEqual([
      expect.objectContaining({
        eventType: "session.runtime.started",
        payload: { executableVersion: "0.147.0" },
        sessionCursor: "3",
      }),
    ]);
  });

  it("rolls back saturated activation completion without a mapping or event", () => {
    const parameters = {
      commandId: "command_session_completion_saturated",
      expectedRevision: "1",
      sessionId,
    } as const;
    startSession(
      database,
      {
        actorId,
        parameters,
        requestDigest: sessionStartRequestDigest(parameters),
      },
      sessionTestRecordedAt,
    );
    claimQueuedSessionActivation(database, sessionId, sessionTestRecordedAt);
    seedSaturatedSessionRevision(database, sessionId);
    const before = sessionWriteSnapshot(database, sessionId);
    expectSaturated(() =>
      completeSessionActivation(
        database,
        {
          executableVersion: "0.147.0",
          runtimeSessionId: "runtime_session_saturated",
          runtimeThreadId: "runtime_thread_saturated",
          sessionId,
        },
        sessionTestRecordedAt,
      ),
    );
    expect(sessionWriteSnapshot(database, sessionId)).toEqual(before);
  });

  it("records a fail-closed activation outcome without fabricating a mapping", () => {
    const parameters = {
      commandId: "command_session_start_failed",
      expectedRevision: "1",
      sessionId,
    } as const;
    startSession(
      database,
      {
        actorId,
        parameters,
        requestDigest: sessionStartRequestDigest(parameters),
      },
      sessionTestRecordedAt,
    );
    claimQueuedSessionActivation(
      database,
      sessionId,
      "2026-08-10T08:00:01.000Z",
    );

    expect(
      failSessionActivation(
        database,
        { reason: "activation_outcome_unknown", sessionId },
        "2026-08-10T08:00:02.000Z",
      ),
    ).toMatchObject({ revision: "3", state: "failed" });
    const persisted = database
      .prepare(
        `SELECT status, runtime_thread_id AS runtimeThreadId,
          failure_reason AS failureReason
         FROM session_runtime_activations WHERE session_id = ?`,
      )
      .get(sessionId) as { readonly runtimeThreadId: unknown };
    expect(persisted).toMatchObject({
      failureReason: "activation_outcome_unknown",
      status: "failed",
    });
    expect(persisted.runtimeThreadId).toBeNull();
  });

  it("ignores the writes of an activation attempt a later stop moved past", () => {
    const parameters = {
      commandId: "command_session_start_stale",
      expectedRevision: "1",
      sessionId,
    } as const;
    startSession(
      database,
      {
        actorId,
        parameters,
        requestDigest: sessionStartRequestDigest(parameters),
      },
      sessionTestRecordedAt,
    );
    const attempt = claimQueuedSessionActivation(
      database,
      sessionId,
      "2026-08-10T08:00:01.000Z",
    );
    expect(attempt?.stopRevision).toBe("0");
    database
      .prepare("UPDATE sessions SET stop_revision = 9 WHERE session_id = ?")
      .run(sessionId);
    const before = sessionWriteSnapshot(database, sessionId);
    failSessionActivation(
      database,
      {
        reason: "activation_failed",
        sessionId,
        ...(attempt?.stopRevision === undefined
          ? {}
          : { stopRevision: attempt.stopRevision }),
      },
      "2026-08-10T08:00:02.000Z",
    );
    completeSessionActivation(
      database,
      {
        executableVersion: "1.0.0",
        runtimeSessionId: "runtime_stale",
        runtimeThreadId: "thread_stale",
        sessionId,
        stopRevision: "0",
      },
      "2026-08-10T08:00:03.000Z",
    );
    expect(sessionWriteSnapshot(database, sessionId)).toEqual(before);
    expect(
      failSessionActivation(
        database,
        { reason: "activation_failed", sessionId, stopRevision: "9" },
        "2026-08-10T08:00:04.000Z",
      ),
    ).toMatchObject({ state: "failed" });
  });

  it("rolls back saturated activation failure without terminalizing it", () => {
    const parameters = {
      commandId: "command_session_failure_saturated",
      expectedRevision: "1",
      sessionId,
    } as const;
    startSession(
      database,
      {
        actorId,
        parameters,
        requestDigest: sessionStartRequestDigest(parameters),
      },
      sessionTestRecordedAt,
    );
    claimQueuedSessionActivation(database, sessionId, sessionTestRecordedAt);
    seedSaturatedSessionRevision(database, sessionId);
    const before = sessionWriteSnapshot(database, sessionId);
    expectSaturated(() =>
      failSessionActivation(
        database,
        { reason: "activation_outcome_unknown", sessionId },
        sessionTestRecordedAt,
      ),
    );
    expect(sessionWriteSnapshot(database, sessionId)).toEqual(before);
  });

  it("recovers the durable native thread identity", () => {
    const parameters = {
      commandId: "command_session_start_recovery",
      expectedRevision: "1",
      sessionId,
    } as const;
    startSession(
      database,
      {
        actorId,
        parameters,
        requestDigest: sessionStartRequestDigest(parameters),
      },
      sessionTestRecordedAt,
    );
    claimQueuedSessionActivation(
      database,
      sessionId,
      "2026-08-10T08:00:01.000Z",
    );
    completeSessionActivation(
      database,
      {
        executableVersion: "0.147.0",
        runtimeSessionId: "runtime_session_recovery",
        runtimeThreadId: "runtime_thread_recovery",
        sessionId,
      },
      "2026-08-10T08:00:02.000Z",
    );

    expect(
      claimReadySessionRecovery(
        database,
        sessionId,
        "2026-08-10T08:00:03.000Z",
      ),
    ).toMatchObject({ status: "recovering" });
    expect(activityTrail(database, sessionId).slice(-1)).toEqual([
      "idle>stopped",
    ]);
    const whileRecovering = activityTrail(database, sessionId);
    expect(
      completeSessionActivation(
        database,
        {
          executableVersion: "0.147.0",
          runtimeSessionId: "runtime_session_recovery",
          runtimeThreadId: "runtime_thread_recovery",
          sessionId,
        },
        "2026-08-10T08:00:04.000Z",
      ),
    ).toMatchObject({ revision: "5", state: "running" });
    expect(activityTrail(database, sessionId)).toEqual([
      ...whileRecovering,
      "stopped>idle",
    ]);
    expect(
      listSessionEvents(database, {
        afterSessionCursor: "3",
        limit: 8,
        sessionId,
      }).items.map(({ eventType, sessionCursor }) => ({
        eventType,
        sessionCursor,
      })),
    ).toEqual([
      {
        eventType: "session.runtime.recovery.requested",
        sessionCursor: "4",
      },
      { eventType: "session.runtime.resumed", sessionCursor: "5" },
    ]);
  });

  it("records why a recovering Session stopped retrying as a revisioned change, and clears it when a try starts or the Session starts", () => {
    const parameters = {
      commandId: "command_session_start_exhausted",
      expectedRevision: "1",
      sessionId,
    } as const;
    startSession(
      database,
      {
        actorId,
        parameters,
        requestDigest: sessionStartRequestDigest(parameters),
      },
      sessionTestRecordedAt,
    );
    claimQueuedSessionActivation(
      database,
      sessionId,
      "2026-08-10T08:00:01.000Z",
    );
    const reason = {
      code: "recovery_exhausted",
      message: `Resuming stopped after 4 tries. Run: maia session resume ${sessionId}`,
    };
    const setReason = (recordedAt: string, failure?: typeof reason) => {
      setRecoveryExhausted({
        activation: readActivation(database, sessionId),
        database,
        ...(failure === undefined ? {} : { failure }),
        recordedAt,
      });
    };
    // Not recovering yet: nothing to record.
    setReason("2026-08-10T08:00:02.000Z", reason);
    expect(readSession(database, sessionId)).not.toHaveProperty("recovery");
    completeSessionActivation(
      database,
      {
        executableVersion: "0.147.0",
        runtimeSessionId: "runtime_session_exhausted",
        runtimeThreadId: "runtime_thread_exhausted",
        sessionId,
      },
      "2026-08-10T08:00:03.000Z",
    );
    claimReadySessionRecovery(database, sessionId, "2026-08-10T08:00:04.000Z");
    // Still retrying: no reason, and clearing a missing reason changes nothing.
    setReason("2026-08-10T08:00:04.500Z");
    expect(readSession(database, sessionId)).not.toHaveProperty("recovery");

    const before = readSession(database, sessionId);
    setReason("2026-08-10T08:00:05.000Z", reason);
    const exhausted = readSession(database, sessionId);
    expect(exhausted).toMatchObject({ recovery: reason, state: "recovering" });
    expect(exhausted).not.toHaveProperty("failure");
    // Clients refresh on a revision change, so the reason moves it and says why.
    expect(BigInt(exhausted.revision)).toBe(BigInt(before.revision) + 1n);
    expect(lastEvent(database, sessionId)).toEqual({
      payload: { recovery: reason },
      type: "session.runtime.recovery.updated",
    });
    // The same cycle records its reason once.
    setReason("2026-08-10T08:00:05.500Z", reason);
    expect(readSession(database, sessionId).revision).toBe(exhausted.revision);

    setReason("2026-08-10T08:00:06.000Z");
    const cleared = readSession(database, sessionId);
    expect(cleared).not.toHaveProperty("recovery");
    expect(BigInt(cleared.revision)).toBe(BigInt(exhausted.revision) + 1n);
    expect(lastEvent(database, sessionId)).toEqual({
      payload: {},
      type: "session.runtime.recovery.updated",
    });

    setReason("2026-08-10T08:00:07.000Z", reason);
    completeSessionActivation(
      database,
      {
        executableVersion: "0.147.0",
        runtimeSessionId: "runtime_session_exhausted",
        runtimeThreadId: "runtime_thread_exhausted",
        sessionId,
      },
      "2026-08-10T08:00:08.000Z",
    );
    expect(readSession(database, sessionId)).toMatchObject({
      state: "running",
    });
    expect(readSession(database, sessionId)).not.toHaveProperty("recovery");
  });

  it("rolls back the checkpoint, the activity event and its head when the checkpoint write fails after the event", () => {
    const parameters = {
      commandId: "command_session_recovery_settle_fails",
      expectedRevision: "1",
      sessionId,
    } as const;
    startSession(
      database,
      {
        actorId,
        parameters,
        requestDigest: sessionStartRequestDigest(parameters),
      },
      sessionTestRecordedAt,
    );
    claimQueuedSessionActivation(database, sessionId, sessionTestRecordedAt);
    completeSessionActivation(
      database,
      {
        executableVersion: "0.147.0",
        runtimeSessionId: "runtime_session_settle_fails",
        runtimeThreadId: "runtime_thread_settle_fails",
        sessionId,
      },
      sessionTestRecordedAt,
    );
    const before = sessionWriteSnapshot(database, sessionId);
    database.exec(
      `CREATE TEMP TRIGGER refuse_checkpoint BEFORE UPDATE OF activity ON sessions
       BEGIN SELECT RAISE(ABORT, 'refused'); END`,
    );
    expect(() =>
      claimReadySessionRecovery(database, sessionId, sessionTestRecordedAt),
    ).toThrow("refused");
    database.exec("DROP TRIGGER refuse_checkpoint");
    expect(sessionWriteSnapshot(database, sessionId)).toEqual(before);
  });

  it("rolls back saturated recovery admission without changing ready authority", () => {
    const parameters = {
      commandId: "command_session_recovery_saturated",
      expectedRevision: "1",
      sessionId,
    } as const;
    startSession(
      database,
      {
        actorId,
        parameters,
        requestDigest: sessionStartRequestDigest(parameters),
      },
      sessionTestRecordedAt,
    );
    claimQueuedSessionActivation(database, sessionId, sessionTestRecordedAt);
    completeSessionActivation(
      database,
      {
        executableVersion: "0.147.0",
        runtimeSessionId: "runtime_session_recovery_saturated",
        runtimeThreadId: "runtime_thread_recovery_saturated",
        sessionId,
      },
      sessionTestRecordedAt,
    );
    seedSaturatedSessionRevision(database, sessionId);
    const before = sessionWriteSnapshot(database, sessionId);
    expectSaturated(() =>
      claimReadySessionRecovery(database, sessionId, sessionTestRecordedAt),
    );
    expect(sessionWriteSnapshot(database, sessionId)).toEqual(before);
  });
});
