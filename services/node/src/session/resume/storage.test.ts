import type { DatabaseSync } from "node:sqlite";

import { EXECUTOR_IDS } from "@maiaos/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  closeApproval,
  openApproval,
  respondToApproval,
} from "../../approval/index.js";
import {
  makeSessionTestDatabase,
  seedSessionTestPrimaryCheckout,
  sessionTestRecordedAt,
} from "../../testing/database.js";
import {
  claimQueuedSessionActivation,
  completeSessionActivation,
  createSession,
  readSession,
  sessionCreateRequestDigest,
  sessionStartRequestDigest,
  startSession,
} from "../storage/index.js";
import {
  claimNextQueuedTurn,
  failTurn,
  markTurnRunning,
  prepareTurnInterrupt,
  reconcileInFlightTurns,
  sendTurn,
  turnInterruptRequestDigest,
  turnSendRequestDigest,
} from "../turn/storage/index.js";

import {
  type AutoResumeOutcome,
  queueResumesAfterStop,
  type ResumeSender,
} from "./index.js";
import { resumeNote } from "./note.js";
import { AUTO_RESUME_ACTOR_ID, autoResumeCommandId } from "./policy.js";

const actorId = "actor_local_user";
const LIMIT = 3;
const firstMinute = Date.parse("2026-08-10T09:00:00.000Z");

/** A clock reading, in minutes after the first one, as the Node would stamp it. */
const at = (minutes: number): string =>
  new Date(firstMinute + minutes * 60_000).toISOString();

const makeReadySession = (database: DatabaseSync): string => {
  seedSessionTestPrimaryCheckout(database, {
    path: "/workspace/project",
    workspaceId: "workspace_01",
  });
  const createParameters = {
    commandId: "command_session_create_for_resume",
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
    commandId: "command_session_start_for_resume",
    expectedRevision: "1",
    sessionId,
  } as const;
  startSession(
    database,
    {
      actorId,
      maximumActiveSessions: 64,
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
  claimQueuedSessionActivation(database, sessionId, "2026-08-10T08:00:02.000Z");
  completeSessionActivation(
    database,
    {
      executableVersion: "0.147.0",
      runtimeSessionId: "runtime_session_resume",
      runtimeThreadId: "runtime_thread_resume",
      sessionId,
    },
    "2026-08-10T08:00:03.000Z",
  );
  return sessionId;
};

let database: DatabaseSync;
let sessionId: string;
let commands = 0;

beforeEach(() => {
  database = makeSessionTestDatabase();
  sessionId = makeReadySession(database);
  commands = 0;
});

afterEach(() => {
  database.close();
});

const revisionOf = (): string => readSession(database, sessionId).revision;

/** A person's turn that the runtime has taken up: in flight when the Node dies. */
const startWork = (minute: number): string => {
  commands += 1;
  const parameters = {
    commandId: `command_work_${String(commands)}`,
    expectedRevision: revisionOf(),
    input: { text: "Refactor the parser.", type: "text" },
    sessionId,
  } as const;
  const { turn } = sendTurn(
    database,
    {
      actorId,
      parameters,
      requestDigest: turnSendRequestDigest(parameters),
    },
    at(minute),
  );
  takeUp(minute);
  return turn.id;
};

/** The runtime takes the oldest queued turn, as it does after a start. */
const takeUp = (minute: number): void => {
  claimNextQueuedTurn(database, sessionId, at(minute));
};

/** The Node's sender: the resume goes through turn storage as the Node. */
const sendAsNode =
  (recordedAt: string): ResumeSender =>
  ({ commandId, expectedRevision, sessionId: target, text }) => {
    const parameters = {
      commandId,
      expectedRevision,
      input: { text, type: "text" },
      sessionId: target,
    } as const;
    return sendTurn(
      database,
      {
        actorId: AUTO_RESUME_ACTOR_ID,
        parameters,
        requestDigest: turnSendRequestDigest(parameters),
      },
      recordedAt,
    ).turn.id;
  };

/** The check a Node start runs after settling the cut turns, at `minute`. */
const queueAt = (minute: number, limit = LIMIT) =>
  queueResumesAfterStop(
    database,
    { limit, recordedAt: at(minute), since: at(minute) },
    sendAsNode(at(minute)),
  );

/** One Node start after a hard stop: it settles the cut turns, then resumes. */
const restart = (
  minute: number,
  limit = LIMIT,
): readonly AutoResumeOutcome[] => {
  reconcileInFlightTurns(database, at(minute));
  return queueAt(minute, limit);
};

/** A hard stop and a start, for a Session whose turn the runtime keeps taking up. */
const crashAndRestart = (minute: number) => {
  const outcomes = restart(minute);
  takeUp(minute);
  return outcomes;
};

const turnRow = (turnId: string) =>
  database
    .prepare(
      "SELECT state, command_id AS commandId, input_text AS text FROM session_turns WHERE turn_id = ?",
    )
    .get(turnId);

const turnCount = (): number =>
  Number(
    database.prepare("SELECT count(*) AS value FROM session_turns").get()
      ?.value,
  );

const opening = (turnId: string, approvalId: string) => ({
  approvalId,
  executor: EXECUTOR_IDS.claudeCode,
  forSessionOffered: false,
  kind: "command" as const,
  reason: undefined,
  sessionId,
  summary: "git push origin feature",
  turnId,
  workspaceId: "workspace_01",
});

const resumed = (turnId: string, resumeTurnId: string): AutoResumeOutcome => ({
  outcome: "resumed",
  resumeTurnId,
  sessionId,
  turnId,
});

const skipped = (
  turnId: string,
  reason: Extract<AutoResumeOutcome, { outcome: "skipped" }>["reason"],
): AutoResumeOutcome => ({ outcome: "skipped", reason, sessionId, turnId });

describe("automatic resume after a hard stop", () => {
  it("queues one resume note behind the turn the stop cut", () => {
    const cutId = startWork(1);

    const outcomes = restart(5);

    const [outcome] = outcomes;
    if (outcome?.outcome !== "resumed") throw new Error("Expected a resume.");
    expect(outcomes).toEqual([resumed(cutId, outcome.resumeTurnId)]);
    expect(turnRow(cutId)).toMatchObject({ state: "outcome-unknown" });
    expect(turnRow(outcome.resumeTurnId)).toEqual({
      commandId: autoResumeCommandId(cutId),
      state: "queued",
      text: resumeNote({ actions: [], limit: LIMIT, resumeNumber: 1 }),
    });
    expect(
      database
        .prepare(
          "SELECT actor_id AS actorId FROM command_receipts WHERE command_id = ?",
        )
        .get(autoResumeCommandId(cutId)),
    ).toEqual({ actorId: "node" });
  });

  it("resumes a turn the stop cut once, however often the check runs", () => {
    startWork(1);
    restart(5);
    const turns = turnCount();

    const again = queueAt(5);

    expect(again).toEqual([]);
    expect(turnCount()).toBe(turns);
  });

  it("resumes three times an hour and leaves the fourth stop for a person", () => {
    startWork(1);

    const results = [10, 20, 30, 40].map((minute) => crashAndRestart(minute));

    expect(results.map(([outcome]) => outcome?.outcome)).toEqual([
      "resumed",
      "resumed",
      "resumed",
      "skipped",
    ]);
    expect(results[3]).toMatchObject([{ reason: "limit_reached" }]);
    const notes = database
      .prepare(
        "SELECT input_text AS text FROM session_turns WHERE command_id LIKE 'auto-resume.%' ORDER BY sequence",
      )
      .all();
    expect(
      notes.map(({ ["text"]: text }) => String(text).split("\n")[0]),
    ).toEqual([
      "Maia automatic resume 1 of 3 allowed in the last hour.",
      "Maia automatic resume 2 of 3 allowed in the last hour.",
      "Maia automatic resume 3 of 3 allowed in the last hour.",
    ]);
    expect(
      database
        .prepare(
          "SELECT count(*) AS value FROM session_turns WHERE state = 'queued'",
        )
        .get(),
    ).toEqual({ value: 0 });
  });

  it("counts a rolling hour: the first resume still counts at 69 minutes, not at 70", () => {
    startWork(1);
    [10, 20, 30, 40].forEach((minute) => crashAndRestart(minute));

    startWork(69);
    const inside = restart(69);
    startWork(70);
    const outside = restart(70);

    expect(inside).toMatchObject([
      { outcome: "skipped", reason: "limit_reached" },
    ]);
    expect(outside).toMatchObject([{ outcome: "resumed" }]);
    expect(
      database
        .prepare(
          "SELECT input_text AS text FROM session_turns ORDER BY sequence DESC LIMIT 1",
        )
        .get()?.text,
    ).toContain("automatic resume 3 of 3");
  });

  it("does not resume at all when the limit is 0", () => {
    startWork(1);

    expect(restart(5, 0)).toMatchObject([
      { outcome: "skipped", reason: "limit_reached" },
    ]);
  });

  it("does not resume a Session whose turn was cut by an earlier start", () => {
    startWork(1);
    reconcileInFlightTurns(database, at(5));

    const outcomes = queueAt(20);

    expect(outcomes).toEqual([]);
  });

  it("does not resume a turn that failed for any other reason", () => {
    const turnId = startWork(1);
    failTurn(
      database,
      { reason: "runtime_failed", state: "failed", turnId },
      at(5),
    );

    expect(queueAt(5)).toEqual([]);
  });

  it("does not resume when a person already queued a later turn", () => {
    startWork(1);
    commands += 1;
    const parameters = {
      commandId: `command_follow_up_${String(commands)}`,
      expectedRevision: revisionOf(),
      input: { text: "Also update the docs.", type: "text" },
      sessionId,
    } as const;
    sendTurn(
      database,
      {
        actorId,
        parameters,
        requestDigest: turnSendRequestDigest(parameters),
      },
      at(2),
    );

    const outcomes = restart(5);

    expect(outcomes).toEqual([]);
    expect(turnCount()).toBe(2);
  });

  it("does not resume after another write to the Session since the cut", () => {
    const cutId = startWork(1);
    reconcileInFlightTurns(database, at(5));
    database
      .prepare(
        "UPDATE sessions SET revision = revision + 1 WHERE session_id = ?",
      )
      .run(sessionId);

    const outcomes = queueAt(5);

    expect(outcomes).toEqual([skipped(cutId, "written_since")]);
  });

  it("does not resume a turn a person asked to interrupt", () => {
    const cutId = startWork(1);
    markTurnRunning(
      database,
      { runtimeTurnId: "runtime_turn_resume", turnId: cutId },
      at(2),
    );
    const parameters = {
      commandId: "command_interrupt_cut",
      expectedRevision: revisionOf(),
      turnId: cutId,
    } as const;
    prepareTurnInterrupt(
      database,
      {
        actorId,
        parameters,
        requestDigest: turnInterruptRequestDigest(parameters),
      },
      at(3),
    );

    expect(restart(5)).toEqual([skipped(cutId, "written_since")]);
  });

  it("does not resume while a request waits for a person", () => {
    const cutId = startWork(1);
    openApproval(database, opening(cutId, "approval_pending_01"), {
      expiresAt: at(120),
      now: at(2),
    });

    expect(restart(5)).toEqual([skipped(cutId, "waiting_on_person")]);
  });

  it("does not resume when the Node cancelled the request nobody was there to answer", () => {
    const cutId = startWork(1);
    openApproval(database, opening(cutId, "approval_cancelled_01"), {
      expiresAt: at(120),
      now: at(2),
    });
    closeApproval(database, {
      approvalId: "approval_cancelled_01",
      now: at(5),
      reason: "The Node stopped.",
      status: "cancelled",
    });

    expect(restart(5)).toEqual([skipped(cutId, "waiting_on_person")]);
  });

  it("flags an approved action in the note instead of retrying it", () => {
    const cutId = startWork(1);
    const approval = openApproval(
      database,
      opening(cutId, "approval_approved_01"),
      {
        expiresAt: at(120),
        now: at(2),
      },
    );
    respondToApproval(database, {
      actorId,
      method: "approval.respond",
      now: at(3),
      parameters: {
        approvalId: approval.approvalId,
        commandId: "command_approve_01",
        decision: "approve",
        requestDigest: approval.requestDigest,
      },
    });

    const [outcome] = restart(5);

    if (outcome?.outcome !== "resumed") throw new Error("Expected a resume.");
    const text = String(turnRow(outcome.resumeTurnId)?.text);
    expect(text).toBe(
      resumeNote({
        actions: [{ kind: "command", summary: "git push origin feature" }],
        limit: LIMIT,
        resumeNumber: 1,
      }),
    );
    expect(text).toContain("may or may not have finished");
  });

  it("leaves a turn an orchestrator dispatched to its Run ledger", () => {
    const cutId = startWork(1);
    database
      .prepare(
        `INSERT INTO run_ledgers(run_id, workspace_id, task_count, created_at)
         VALUES ('run_resume_01', 'workspace_01', 1, ?)`,
      )
      .run(at(1));
    database
      .prepare(
        `INSERT INTO run_ledger_tasks(
           task_id, run_id, client_key, objective, revision, created_at, updated_at
         ) VALUES ('task_resume_01', 'run_resume_01', 'one', 'Brief.', 1, ?, ?)`,
      )
      .run(at(1), at(1));
    database
      .prepare(
        `INSERT INTO run_ledger_dispatches(
           dispatch_id, run_id, task_id, ordinal, session_id, turn_id, state,
           created_at, updated_at
         ) VALUES ('dispatch_resume_01', 'run_resume_01', 'task_resume_01', 1, ?, ?, 'active', ?, ?)`,
      )
      .run(sessionId, cutId, at(1), at(1));

    expect(restart(5)).toEqual([skipped(cutId, "ledger_dispatch")]);
  });

  it("leaves a Session that is not running for a person, with the Node's reason", () => {
    const cutId = startWork(1);
    database
      .prepare("UPDATE sessions SET state = 'stopped' WHERE session_id = ?")
      .run(sessionId);

    const outcomes = restart(5);

    expect(outcomes).toMatchObject([
      {
        code: expect.any(String),
        outcome: "skipped",
        reason: "refused",
        turnId: cutId,
      },
    ]);
    expect(turnCount()).toBe(1);
  });
});
