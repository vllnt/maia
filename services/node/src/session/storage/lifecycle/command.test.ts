import type { DatabaseSync } from "node:sqlite";

import { DEFAULT_MAX_SESSION_TREE_LIVE_DESCENDANTS } from "@maiaos/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  makeSessionTestDatabase,
  seedSessionTestPrimaryCheckout,
  sessionTestRecordedAt,
} from "../../../testing/database/index.js";
import {
  claimNextQueuedTurn,
  markTurnRunning,
  sendTurn,
  showTurn,
  turnSendRequestDigest,
} from "../../turn/storage/index.js";
import {
  claimQueuedSessionActivation,
  completeSessionActivation,
  failSessionActivation,
  startSession,
} from "../activation/index.js";
import { readSessionActivation } from "../activation/index.js";
import {
  claimReadySessionRecovery,
  setRecoveryExhausted,
} from "../activation/index.js";
import { createSession } from "../create/index.js";
import { listSessionEvents } from "../events/index.js";
import {
  listSessions,
  readSession,
  reportUnreadableFailures,
  sessionCreateRequestDigest,
  sessionLifecycleRequestDigest,
  sessionStartRequestDigest,
  showSession,
  type UnreadableFailure,
} from "../record/index.js";

import { resumeSession, stopSession } from "./command.js";

const actorId = "actor_local_user";
const threadIdentity = {
  runtimeSessionId: "runtime_session_lifecycle",
  runtimeThreadId: "runtime_thread_lifecycle",
};

/** A started Session; a `suffix` adds another one beside the first, in the same checkout. */
const createStartedSession = (database: DatabaseSync, suffix = ""): string => {
  if (suffix === "")
    seedSessionTestPrimaryCheckout(database, {
      path: "/workspace/project",
      workspaceId: "workspace_01",
    });
  const createParameters = {
    commandId: `command_lifecycle_create${suffix}`,
    expectedRevision: "0",
    workspaceId: "workspace_01",
  } as const;
  const sessionId = createSession(
    database,
    {
      actorId,
      parameters: createParameters,
      requestDigest: sessionCreateRequestDigest(createParameters),
    },
    sessionTestRecordedAt,
  ).session.id;
  const startParameters = {
    commandId: `command_lifecycle_start${suffix}`,
    expectedRevision: "1",
    sessionId,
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
    "2026-08-10T08:00:01.000Z",
  );
  return sessionId;
};

const makeReadySession = (database: DatabaseSync, suffix = ""): string => {
  const sessionId = createStartedSession(database, suffix);
  claimQueuedSessionActivation(database, sessionId, "2026-08-10T08:00:02.000Z");
  completeSessionActivation(
    database,
    { executableVersion: "0.147.0", sessionId, ...threadIdentity },
    "2026-08-10T08:00:03.000Z",
  );
  return sessionId;
};

const readActivation = (database: DatabaseSync, sessionId: string) => {
  const activation = readSessionActivation(database, sessionId);
  if (activation === undefined)
    throw new Error("The test Session has no activation.");
  return activation;
};

const lifecycleInput = (
  method: "session.resume" | "session.stop",
  parameters: {
    readonly commandId: string;
    readonly expectedRevision: string;
    readonly sessionId: string;
  },
) => ({
  actorId,
  parameters,
  requestDigest: sessionLifecycleRequestDigest(method, parameters),
});

const stop = (
  database: DatabaseSync,
  parameters: Parameters<typeof lifecycleInput>[1],
) =>
  stopSession(
    database,
    lifecycleInput("session.stop", parameters),
    "2026-08-10T08:00:10.000Z",
  );

const resume = (
  database: DatabaseSync,
  parameters: Parameters<typeof lifecycleInput>[1],
) =>
  resumeSession(
    database,
    lifecycleInput("session.resume", parameters),
    "2026-08-10T08:00:20.000Z",
  );

const send = (
  database: DatabaseSync,
  input: {
    readonly commandId: string;
    readonly expectedRevision: string;
    readonly sessionId: string;
  },
) => {
  const parameters = {
    ...input,
    input: { text: `Prompt for ${input.commandId}`, type: "text" },
  } as const;
  return sendTurn(
    database,
    { actorId, parameters, requestDigest: turnSendRequestDigest(parameters) },
    "2026-08-10T08:00:04.000Z",
  ).turn;
};

describe("Session stop and resume storage", () => {
  let database: DatabaseSync;

  beforeEach(() => {
    database = makeSessionTestDatabase();
  });

  afterEach(() => {
    database.close();
  });

  it("keeps the store's error when SQLite already ended the stop's transaction", () => {
    const sessionId = makeReadySession(database);
    // A failure SQLite answers by rolling the whole transaction back, as on a full disk.
    database.exec(`CREATE TRIGGER stop_fails BEFORE UPDATE ON session_runtime_activations
      BEGIN SELECT RAISE(ROLLBACK, 'database or disk is full'); END`);
    let failure: unknown;
    try {
      stop(database, {
        commandId: "command_stop",
        expectedRevision: "3",
        sessionId,
      });
    } catch (error) {
      failure = error;
    }
    database.exec("DROP TRIGGER stop_fails");

    expect(String(failure)).toMatch(/database or disk is full/u);
    expect(database.isTransaction).toBe(false);
    expect(readSession(database, sessionId)).toMatchObject({ revision: "3" });
  });

  it("stops a running Session, settles its turns and replays the receipt", () => {
    const sessionId = makeReadySession(database);
    const running = send(database, {
      commandId: "command_turn_running",
      expectedRevision: "3",
      sessionId,
    });
    claimNextQueuedTurn(database, sessionId, "2026-08-10T08:00:05.000Z");
    markTurnRunning(
      database,
      { runtimeTurnId: "runtime_turn", turnId: running.id },
      "2026-08-10T08:00:06.000Z",
    );
    const queued = send(database, {
      commandId: "command_turn_queued",
      expectedRevision: "6",
      sessionId,
    });
    const parameters = {
      commandId: "command_stop",
      expectedRevision: "7",
      sessionId,
    };
    const stopped = stop(database, parameters);

    expect(stopped).toMatchObject({
      delivery: "new",
      method: "session.stop",
      session: { revision: "10", state: "stopped" },
    });
    expect(showTurn(database, running.id).turn).toMatchObject({
      failureReason: "runtime_exited",
      state: "outcome-unknown",
    });
    expect(showTurn(database, queued.id).turn).toMatchObject({
      failureReason: "turn_rejected",
      state: "failed",
    });
    expect(readSessionActivation(database, sessionId)).toMatchObject({
      status: "stopped",
      ...threadIdentity,
    });
    const events = listSessionEvents(database, {
      afterSessionCursor: "0",
      limit: 32,
      sessionId,
    }).items;
    expect(events.at(-1)).toMatchObject({
      commandId: "command_stop",
      eventType: "session.stopped",
    });
    expect(stop(database, parameters)).toEqual({
      ...stopped,
      delivery: "duplicate",
    });
    expect(() =>
      stop(database, {
        commandId: "command_stop_again",
        expectedRevision: "10",
        sessionId,
      }),
    ).toThrow("The session is stopped.");
  });

  it("resumes a stopped Session on its recorded runtime thread", () => {
    const sessionId = makeReadySession(database);
    expect(() =>
      resume(database, {
        commandId: "command_resume_running",
        expectedRevision: "3",
        sessionId,
      }),
    ).toThrow("The session is running.");
    stop(database, {
      commandId: "command_stop",
      expectedRevision: "3",
      sessionId,
    });
    expect(() =>
      resume(database, {
        commandId: "command_resume_stale",
        expectedRevision: "3",
        sessionId,
      }),
    ).toThrow(
      "The session revision changed before the command: it is now 4; retry at that revision with the same command id.",
    );
    const resumed = resume(database, {
      commandId: "command_resume",
      expectedRevision: "4",
      sessionId,
    });

    expect(resumed.session).toMatchObject({
      revision: "5",
      state: "recovering",
    });
    expect(readSessionActivation(database, sessionId)).toMatchObject({
      status: "recovering",
      ...threadIdentity,
    });
    expect(
      completeSessionActivation(
        database,
        { executableVersion: "0.147.0", sessionId, ...threadIdentity },
        "2026-08-10T08:00:21.000Z",
      ).state,
    ).toBe("running");
  });

  it("holds a resume to the recorded identity once a turn reached the runtime, and frees it before", () => {
    const resumeStopped = (sessionId: string, suffix: string) => {
      stop(database, {
        commandId: `command_stop_${suffix}`,
        expectedRevision: readSession(database, sessionId).revision,
        sessionId,
      });
      resume(database, {
        commandId: `command_resume_${suffix}`,
        expectedRevision: readSession(database, sessionId).revision,
        sessionId,
      });
    };
    const other = {
      executableVersion: "0.147.0",
      runtimeSessionId: "other",
      runtimeThreadId: "other",
    };
    const used = makeReadySession(database);
    const turn = send(database, {
      commandId: "command_turn_reached",
      expectedRevision: "3",
      sessionId: used,
    });
    claimNextQueuedTurn(database, used, "2026-08-10T08:00:05.000Z");
    markTurnRunning(
      database,
      { runtimeTurnId: "runtime_turn", turnId: turn.id },
      "2026-08-10T08:00:06.000Z",
    );
    resumeStopped(used, "used");
    expect(readActivation(database, used)).not.toHaveProperty("empty");
    expect(() =>
      completeSessionActivation(
        database,
        { ...other, sessionId: used },
        "2026-08-10T08:00:21.000Z",
      ),
    ).toThrow("The resumed runtime identity does not match");

    const idle = makeReadySession(database, "_idle");
    resumeStopped(idle, "idle");
    expect(readActivation(database, idle)).toMatchObject({ empty: true });
    expect(
      completeSessionActivation(
        database,
        { ...other, sessionId: idle },
        "2026-08-10T08:00:21.000Z",
      ).state,
    ).toBe("running");
  });

  it("drops the exhaustion write of a try that a resume replaced, even before the resume registers", () => {
    const sessionId = makeReadySession(database);
    // The recovery claim and the resume share one clock reading.
    claimReadySessionRecovery(database, sessionId, "2026-08-10T08:00:20.000Z");
    // The fourth try read its activation, then lost the race to a resume.
    const staleTry = readActivation(database, sessionId);
    const exhausted = {
      code: "recovery_exhausted",
      message: "Resuming stopped.",
    };
    setRecoveryExhausted({
      activation: staleTry,
      database,
      failure: exhausted,
      recordedAt: "2026-08-10T08:00:06.000Z",
    });
    const stopped = readSession(database, sessionId);
    const resumed = resume(database, {
      commandId: "command_resume_before_stale_write",
      expectedRevision: stopped.revision,
      sessionId,
    });
    expect(resumed.session).not.toHaveProperty("recovery");
    expect(
      readActivation(database, sessionId).updatedAt > staleTry.updatedAt,
    ).toBe(true);

    // The resume still validates its repository and has not registered. The
    // stale callback arrives now and must leave the new cycle alone.
    setRecoveryExhausted({
      activation: staleTry,
      database,
      failure: exhausted,
      recordedAt: "2026-08-10T08:00:21.000Z",
    });
    const after = readSession(database, sessionId);
    expect(after).not.toHaveProperty("recovery");
    expect(after.revision).toBe(resumed.session.revision);

    // The new cycle exhausts through its own activation read.
    setRecoveryExhausted({
      activation: readActivation(database, sessionId),
      database,
      failure: exhausted,
      recordedAt: "2026-08-10T08:00:22.000Z",
    });
    expect(readSession(database, sessionId)).toHaveProperty("recovery");
  });

  describe("on a clock that never moves", () => {
    // The fixture reached ready at this instant, so every write below repeats it.
    const at = "2026-08-10T08:00:03.000Z";
    const lifecycle = (
      method: "session.resume" | "session.stop",
      database: DatabaseSync,
      sessionId: string,
    ) => {
      const parameters = {
        commandId: `command_${method}_${String(Math.random())}`,
        expectedRevision: readSession(database, sessionId).revision,
        sessionId,
      };
      const run = method === "session.stop" ? stopSession : resumeSession;
      run(database, lifecycleInput(method, parameters), at);
    };
    // Each way a Session leaves its recovery cycle and then recovers again.
    const returns: readonly (readonly [
      string,
      (database: DatabaseSync, sessionId: string) => void,
    ])[] = [
      [
        "completes, then recovers",
        (database, sessionId) => {
          completeSessionActivation(
            database,
            { executableVersion: "0.147.0", sessionId, ...threadIdentity },
            at,
          );
          claimReadySessionRecovery(database, sessionId, at);
        },
      ],
      [
        "fails, then resumes",
        (database, sessionId) => {
          failSessionActivation(
            database,
            { reason: "runtime_exited", sessionId },
            at,
          );
          lifecycle("session.resume", database, sessionId);
        },
      ],
      [
        "stops, then resumes",
        (database, sessionId) => {
          lifecycle("session.stop", database, sessionId);
          lifecycle("session.resume", database, sessionId);
        },
      ],
    ];

    it.each(returns)(
      "drops the reason write of an older recovery cycle that %s",
      (_name, leave) => {
        const sessionId = makeReadySession(database);
        claimReadySessionRecovery(database, sessionId, at);
        const staleTry = readActivation(database, sessionId);
        leave(database, sessionId);
        expect(readSession(database, sessionId).state).toBe("recovering");
        expect(
          readActivation(database, sessionId).updatedAt > staleTry.updatedAt,
        ).toBe(true);

        const before = readSession(database, sessionId);
        setRecoveryExhausted({
          activation: staleTry,
          database,
          failure: { code: "recovery_exhausted", message: "Resuming stopped." },
          recordedAt: at,
        });
        expect(readSession(database, sessionId)).toEqual(before);
      },
    );
  });

  it("resumes a recovering Session on its thread and keeps its queued turn", () => {
    const sessionId = makeReadySession(database);
    const queued = send(database, {
      commandId: "command_turn_queued_recovering",
      expectedRevision: "3",
      sessionId,
    });
    claimReadySessionRecovery(database, sessionId, "2026-08-10T08:00:05.000Z");
    setRecoveryExhausted({
      activation: readActivation(database, sessionId),
      database,
      failure: { code: "recovery_exhausted", message: "Resuming stopped." },
      recordedAt: "2026-08-10T08:00:06.000Z",
    });
    const { revision, state } = readSession(database, sessionId);
    expect(state).toBe("recovering");
    expect(readSession(database, sessionId)).toHaveProperty("recovery");

    const resumed = resume(database, {
      commandId: "command_resume_recovering",
      expectedRevision: revision,
      sessionId,
    });
    expect(resumed.session).not.toHaveProperty("recovery");

    expect(resumed.session.state).toBe("recovering");
    expect(resumed.session.revision).not.toBe(revision);
    expect(showTurn(database, queued.id).turn.state).toBe("queued");
    expect(readSessionActivation(database, sessionId)).toMatchObject({
      status: "recovering",
      ...threadIdentity,
    });
    expect(
      completeSessionActivation(
        database,
        { executableVersion: "0.147.0", sessionId, ...threadIdentity },
        "2026-08-10T08:00:21.000Z",
      ).state,
    ).toBe("running");
  });

  it("settles the in-flight turn and records the recovery in one transaction", () => {
    const sessionId = makeReadySession(database);
    const claimed = send(database, {
      commandId: "command_turn_claimed",
      expectedRevision: "3",
      sessionId,
    });
    claimNextQueuedTurn(database, sessionId, "2026-08-10T08:00:05.000Z");
    database.exec(
      `CREATE TEMP TRIGGER refuse_recovery BEFORE UPDATE OF status ON session_runtime_activations
       WHEN NEW.status = 'recovering'
       BEGIN SELECT RAISE(ABORT, 'refused'); END`,
    );
    expect(() =>
      claimReadySessionRecovery(
        database,
        sessionId,
        "2026-08-10T08:00:06.000Z",
      ),
    ).toThrow("refused");
    database.exec("DROP TRIGGER refuse_recovery");
    // The refused recovery leaves the turn unchanged, so a restart settles both.
    expect(showTurn(database, claimed.id).turn.state).toBe("dispatching");
    expect(readSessionActivation(database, sessionId)?.status).toBe("ready");

    claimReadySessionRecovery(database, sessionId, "2026-08-10T08:00:07.000Z");
    expect(showTurn(database, claimed.id).turn).toMatchObject({
      failureReason: "runtime_exited",
      state: "outcome-unknown",
    });
    expect(readSessionActivation(database, sessionId)?.status).toBe(
      "recovering",
    );
  });

  it("resumes a Session stopped before launch as a fresh launch", () => {
    const sessionId = createStartedSession(database);
    const stopped = stop(database, {
      commandId: "command_stop_queued",
      expectedRevision: "2",
      sessionId,
    });
    expect(readSessionActivation(database, sessionId)).toMatchObject({
      status: "stopped",
    });
    expect(
      readSessionActivation(database, sessionId)?.runtimeThreadId,
    ).toBeUndefined();
    const resumed = resume(database, {
      commandId: "command_resume_queued",
      expectedRevision: stopped.session.revision,
      sessionId,
    });

    expect(resumed.session.state).toBe("starting");
    expect(
      claimQueuedSessionActivation(
        database,
        sessionId,
        "2026-08-10T08:00:21.000Z",
      ),
    ).toMatchObject({ status: "launching" });
  });

  it("starts a fresh runtime when resuming a Session stopped before its first start", () => {
    seedSessionTestPrimaryCheckout(database, {
      path: "/workspace/project",
      workspaceId: "workspace_01",
    });
    const createParameters = {
      commandId: "command_idle_create",
      expectedRevision: "0",
      workspaceId: "workspace_01",
    } as const;
    const { session } = createSession(
      database,
      {
        actorId,
        parameters: createParameters,
        requestDigest: sessionCreateRequestDigest(createParameters),
      },
      sessionTestRecordedAt,
    );
    expect(session.state).toBe("idle");
    const stopped = stop(database, {
      commandId: "command_stop_idle",
      expectedRevision: session.revision,
      sessionId: session.id,
    });
    expect(stopped).toMatchObject({
      delivery: "new",
      receipt: { method: "session.stop", state: "succeeded" },
      session: { state: "stopped" },
    });
    const resumed = resumeSession(
      database,
      {
        ...lifecycleInput("session.resume", {
          commandId: "command_resume_idle",
          expectedRevision: stopped.session.revision,
          sessionId: session.id,
        }),
        provider: { model: "model", poolId: "pool", providerId: "provider" },
      },
      "2026-08-10T08:00:20.000Z",
    );
    expect(resumed.session).toMatchObject({
      id: session.id,
      state: "starting",
    });
    expect(readSessionActivation(database, session.id)).toMatchObject({
      provider: { model: "model", poolId: "pool", providerId: "provider" },
      status: "queued",
    });
  });

  it("keeps a failed Session's runtime thread so a resume reuses it", () => {
    const sessionId = makeReadySession(database);
    const failed = failSessionActivation(
      database,
      { reason: "runtime_exited", sessionId },
      "2026-08-10T08:00:05.000Z",
    );
    expect(failed.state).toBe("failed");
    expect(readSessionActivation(database, sessionId)).toMatchObject({
      failureReason: "runtime_exited",
      status: "failed",
      ...threadIdentity,
    });
    const resumed = resume(database, {
      commandId: "command_resume_failed",
      expectedRevision: failed.revision,
      sessionId,
    });

    expect(resumed.session.state).toBe("recovering");
    expect(readSessionActivation(database, sessionId)).toMatchObject({
      status: "recovering",
      ...threadIdentity,
    });
    expect(
      readSessionActivation(database, sessionId)?.failureReason,
    ).toBeUndefined();
  });

  it("shows why a Session failed until a resume clears it", () => {
    const sessionId = makeReadySession(database);
    const failure = {
      code: "command_not_implemented",
      message: "Codex is not authorized on this node.",
    };
    const failed = failSessionActivation(
      database,
      { failure, reason: "runtime_exited", sessionId },
      "2026-08-10T08:00:05.000Z",
    );
    const event = listSessionEvents(database, {
      afterSessionCursor: "0",
      limit: 32,
      sessionId,
    }).items.find((entry) => entry.eventType === "session.runtime.failed");

    expect(failed.failure).toEqual(failure);
    expect(event?.payload).toMatchObject({ failure, reason: "runtime_exited" });
    const resumed = resume(database, {
      commandId: "command_resume_after_failure",
      expectedRevision: failed.revision,
      sessionId,
    });
    expect(resumed.session.failure).toBeUndefined();
    expect(
      database
        .prepare(
          "SELECT failure_code IS NULL AND failure_message IS NULL AS cleared FROM session_runtime_activations WHERE session_id = ?",
        )
        .get(sessionId),
    ).toEqual({ cleared: 1 });
  });

  it("reads a Session whose stored failure is malformed as one without a failure and reports each record once", () => {
    const sessionId = makeReadySession(database);
    failSessionActivation(
      database,
      {
        failure: { code: "runtime_failed", message: "Codex failed." },
        reason: "runtime_exited",
        sessionId,
      },
      "2026-08-10T08:00:05.000Z",
    );
    const unreadable: UnreadableFailure[] = [];
    reportUnreadableFailures(database, (failure) => {
      unreadable.push(failure);
    });
    const reads = [
      "failure_code = 'runtime-'",
      "failure_message = NULL, failure_code = 'runtime_failed'",
    ].map((change) => {
      database
        .prepare(
          `UPDATE session_runtime_activations SET ${change} WHERE session_id = ?`,
        )
        .run(sessionId);
      const shown = showSession(database, sessionId).session;
      const [listed] = listSessions(database, {}).items;
      // Internal callers read the Session too, and never throw on it.
      return [
        shown.state,
        shown.failure,
        listed?.state,
        listed?.failure,
        readSession(database, sessionId).failure,
      ];
    });

    expect(reads).toEqual(
      Array.from({ length: 2 }, () => [
        "failed",
        undefined,
        "failed",
        undefined,
        undefined,
      ]),
    );
    expect(unreadable).toEqual([{ id: sessionId, kind: "session" }]);
  });

  it("storage rejects stopped activations with a failure or a partial thread", () => {
    const sessionId = makeReadySession(database);
    stop(database, {
      commandId: "command_stop",
      expectedRevision: "3",
      sessionId,
    });

    expect(() => {
      database
        .prepare(
          "UPDATE session_runtime_activations SET failure_reason = 'runtime_exited' WHERE session_id = ?",
        )
        .run(sessionId);
    }).toThrow(/CHECK constraint/u);
    expect(() => {
      database
        .prepare(
          "UPDATE session_runtime_activations SET runtime_session_id = NULL WHERE session_id = ?",
        )
        .run(sessionId);
    }).toThrow(/CHECK constraint/u);
    expect(() => {
      database
        .prepare(
          "UPDATE session_runtime_activations SET status = 'queued' WHERE session_id = ?",
        )
        .run(sessionId);
    }).toThrow(/CHECK constraint/u);
  });
});

it("applies the configured cap on resume and replays its receipt even at a lower cap", () => {
  const database = makeSessionTestDatabase();
  try {
    const sessionId = makeReadySession(database);
    const stopped = stop(database, {
      commandId: "command_cap_stop",
      expectedRevision: "3",
      sessionId,
    });
    const createParameters = {
      commandId: "command_cap_other_create",
      expectedRevision: "0",
      workspaceId: "workspace_01",
    } as const;
    const other = createSession(
      database,
      {
        actorId,
        parameters: createParameters,
        requestDigest: sessionCreateRequestDigest(createParameters),
      },
      sessionTestRecordedAt,
    );
    const startParameters = {
      commandId: "command_cap_other_start",
      expectedRevision: "1",
      sessionId: other.session.id,
    };
    startSession(
      database,
      {
        actorId,
        parameters: startParameters,
        provider: { model: "model", poolId: "pool", providerId: "provider" },
        requestDigest: sessionStartRequestDigest(startParameters),
      },
      "2026-08-10T08:00:11.000Z",
    );
    const input = lifecycleInput("session.resume", {
      commandId: "command_cap_resume",
      expectedRevision: stopped.session.revision,
      sessionId,
    });
    const before = listSessionEvents(database, {
      afterSessionCursor: "0",
      limit: 32,
      sessionId,
    });
    expect(() =>
      resumeSession(
        database,
        { ...input, maximumActiveSessions: 1 },
        "2026-08-10T08:00:20.000Z",
      ),
    ).toThrow(expect.objectContaining({ code: "saturated" }));
    expect(
      listSessionEvents(database, {
        afterSessionCursor: "0",
        limit: 32,
        sessionId,
      }),
    ).toEqual(before);
    const resumed = resumeSession(
      database,
      { ...input, maximumActiveSessions: 2 },
      "2026-08-10T08:00:20.000Z",
    );
    expect(resumed.delivery).toBe("new");
    expect(
      resumeSession(
        database,
        { ...input, maximumActiveSessions: 1 },
        "2026-08-10T08:00:21.000Z",
      ).delivery,
    ).toBe("duplicate");
  } finally {
    database.close();
  }
});

it("refuses to resume a Session of an archived Project, replays an earlier resume and resumes after restore", () => {
  const database = makeSessionTestDatabase();
  const setArchivedAt = (archivedAt = "") =>
    database
      .prepare(
        `UPDATE projects SET archived_at = NULLIF(?, '') WHERE project_id =
           (SELECT project_id FROM workspaces WHERE workspace_id = 'workspace_01')`,
      )
      .run(archivedAt);
  try {
    const sessionId = makeReadySession(database);
    stop(database, {
      commandId: "command_archived_stop",
      expectedRevision: "3",
      sessionId,
    });
    const earlier = {
      commandId: "command_archived_resume_earlier",
      expectedRevision: "4",
      sessionId,
    };
    const resumed = resume(database, earlier);
    const stopped = stop(database, {
      commandId: "command_archived_stop_again",
      expectedRevision: resumed.session.revision,
      sessionId,
    });
    setArchivedAt("2026-08-10T08:00:15.000Z");
    const later = {
      commandId: "command_archived_resume",
      expectedRevision: stopped.session.revision,
      sessionId,
    };
    const before = listSessionEvents(database, {
      afterSessionCursor: "0",
      limit: 32,
      sessionId,
    });
    expect(() => resume(database, later)).toThrow(
      expect.objectContaining({
        code: "storage_conflict",
        message: expect.stringContaining("The Project is archived"),
      }),
    );
    expect(
      listSessionEvents(database, {
        afterSessionCursor: "0",
        limit: 32,
        sessionId,
      }),
    ).toEqual(before);
    expect(readSession(database, sessionId).state).toBe("stopped");
    expect(resume(database, earlier)).toEqual({
      ...resumed,
      delivery: "duplicate",
    });
    setArchivedAt();
    expect(resume(database, later).session).toMatchObject({
      state: "recovering",
    });
  } finally {
    database.close();
  }
});

it("refuses resuming an ended child when the root tree already sits at the Node live descendant cap, then admits once a slot frees", () => {
  const database = makeSessionTestDatabase();
  try {
    seedSessionTestPrimaryCheckout(database, {
      path: "/workspace/project",
      workspaceId: "workspace_01",
    });
    const makeChild = (commandId: string, parentSessionId?: string) => {
      const parameters = {
        commandId,
        expectedRevision: "0" as const,
        workspaceId: "workspace_01",
      };
      return createSession(
        database,
        {
          actorId,
          parameters,
          ...(parentSessionId === undefined ? {} : { parentSessionId }),
          requestDigest: sessionCreateRequestDigest(parameters),
        },
        sessionTestRecordedAt,
      ).session;
    };
    const root = makeChild("command_tree_resume_root");
    const liveLeaves: string[] = [];
    // 7 stopped children × 4 live grandchildren (28) + 1 stopped child × 3 live grandchildren (3) = 31 live descendants.
    Array.from({ length: 8 }, (_, n) => n).forEach((n) => {
      const child = makeChild(
        `command_tree_resume_child_${String(n)}`,
        root.id,
      );
      Array.from({ length: n === 7 ? 3 : 4 }, (_, m) => m).forEach((m) => {
        liveLeaves.push(
          makeChild(
            `command_tree_resume_gc_${String(n)}_${String(m)}`,
            child.id,
          ).id,
        );
      });
      database
        .prepare("UPDATE sessions SET state = 'stopped' WHERE session_id = ?")
        .run(child.id);
    });
    expect(liveLeaves).toHaveLength(
      DEFAULT_MAX_SESSION_TREE_LIVE_DESCENDANTS - 1,
    );

    // Create a stopped target child under liveLeaves[0], then fill slot 32 under liveLeaves[1].
    const stoppedLeaf = makeChild(
      "command_tree_resume_target",
      liveLeaves[0] ?? "",
    );
    stop(database, {
      commandId: "command_tree_resume_stop_target",
      expectedRevision: stoppedLeaf.revision,
      sessionId: stoppedLeaf.id,
    });
    const fillerLeaf = makeChild(
      "command_tree_resume_filler",
      liveLeaves[1] ?? "",
    );
    expect(fillerLeaf.state).toBe("idle");

    const currentStopped = readSession(database, stoppedLeaf.id);
    const before = listSessionEvents(database, {
      afterSessionCursor: "0",
      limit: 32,
      sessionId: stoppedLeaf.id,
    });
    // liveLeaves[0] has 0 live direct children, yet resuming stoppedLeaf trips the 32-live root-tree cap.
    const refusedParameters = {
      commandId: "command_tree_resume_refused",
      expectedRevision: currentStopped.revision,
      parent: {
        children: { live: 0, total: 0 },
        sessionId: liveLeaves[0] ?? "",
      },
      sessionId: stoppedLeaf.id,
    } as const;
    expect(() =>
      resumeSession(
        database,
        {
          actorId,
          maximumActiveSessions: 64,
          parameters: refusedParameters,
          requestDigest: sessionLifecycleRequestDigest(
            "session.resume",
            refusedParameters,
          ),
        },
        "2026-08-10T08:00:20.000Z",
      ),
    ).toThrow(expect.objectContaining({ code: "spawn_concurrency_exceeded" }));
    expect(readSession(database, stoppedLeaf.id).state).toBe("stopped");
    expect(
      listSessionEvents(database, {
        afterSessionCursor: "0",
        limit: 32,
        sessionId: stoppedLeaf.id,
      }),
    ).toEqual(before);

    // Stopping one live descendant frees a slot so the resume succeeds.
    database
      .prepare("UPDATE sessions SET state = 'stopped' WHERE session_id = ?")
      .run(liveLeaves[1] ?? "");
    const admittedParameters = {
      commandId: "command_tree_resume_admitted",
      expectedRevision: currentStopped.revision,
      parent: {
        children: { live: 0, total: 0 },
        sessionId: liveLeaves[0] ?? "",
      },
      sessionId: stoppedLeaf.id,
    } as const;
    const resumed = resumeSession(
      database,
      {
        actorId,
        maximumActiveSessions: 64,
        parameters: admittedParameters,
        provider: { model: "model", poolId: "pool", providerId: "provider" },
        requestDigest: sessionLifecycleRequestDigest(
          "session.resume",
          admittedParameters,
        ),
      },
      "2026-08-10T08:00:21.000Z",
    );
    expect(resumed.session.state).toBe("starting");
  } finally {
    database.close();
  }
});
