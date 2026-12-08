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
import { makeReadySession as makeTestSession } from "../../testing/ready-session.js";
import { TURN_RESUMED_CODE } from "../parent-wake/storage/index.js";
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
  completeTurn,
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
  resumeWaitingTurn,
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

/** A person's message to a busy Session: it queues behind the turn the runtime holds. */
const queueFollowUp = (minute: number): string => {
  commands += 1;
  const parameters = {
    commandId: `command_follow_up_${String(commands)}`,
    expectedRevision: revisionOf(),
    input: { text: "Also update the docs.", type: "text" },
    sessionId,
  } as const;
  return sendTurn(
    database,
    {
      actorId,
      parameters,
      requestDigest: turnSendRequestDigest(parameters),
    },
    at(minute),
  ).turn.id;
};

/** The runtime takes the oldest queued turn, as it does after a start. */
const takeUp = (minute: number): void => {
  claimNextQueuedTurn(database, sessionId, at(minute));
};

/** The Node's sender: the resume goes through turn storage as the Node. */
const sendAsNode =
  (recordedAt: string): ResumeSender =>
  ({ commandId, expectedRevision, first, sessionId: target, text }) => {
    const parameters = {
      commandId,
      ...(first ? { delivery: "now" as const } : {}),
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

/** The Session's turns in the order the runtime takes them up. */
const queueOrder = (): readonly unknown[] =>
  database
    .prepare("SELECT turn_id AS id FROM session_turns ORDER BY sequence")
    .all()
    .map((row) => row.id);

const turnCount = (): number =>
  Number(
    database.prepare("SELECT count(*) AS value FROM session_turns").get()
      ?.value,
  );

const approvalStatus = (approvalId: string): unknown =>
  database
    .prepare("SELECT status FROM session_approvals WHERE approval_id = ?")
    .get(approvalId)?.status;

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

const asking = (turnId: string, approvalId: string) => ({
  ...opening(turnId, approvalId),
  kind: "question" as const,
  options: [
    { label: "Red", optionId: "option_1" },
    { label: "Blue", optionId: "option_2" },
  ],
  summary: "Colour\nWhich one?",
});

const resumed = (turnId: string, resumeTurnId: string): AutoResumeOutcome => ({
  outcome: "resumed",
  resumeTurnId,
  sessionId,
  turnId,
});

const queuedBehind = (
  turnId: string,
  reason: Extract<AutoResumeOutcome, { outcome: "queued_behind" }>["reason"],
): AutoResumeOutcome => ({
  outcome: "queued_behind",
  reason,
  sessionId,
  turnId,
});

const skipped = (
  turnId: string,
  reason: Extract<AutoResumeOutcome, { outcome: "skipped" }>["reason"],
): AutoResumeOutcome => ({ outcome: "skipped", reason, sessionId, turnId });

/** A hold on the Session's Project, placed and released at the given minutes, as an update's drain leaves it. */
const seedReleasedHold = ({
  placed,
  reason = "Node update",
  released,
}: {
  readonly placed: number;
  readonly reason?: string;
  readonly released: number;
}): void => {
  commands += 1;
  const holdId = `hold_${String(commands).padStart(32, "0")}`;
  const { projectId } = database
    .prepare(
      "SELECT project_id AS projectId FROM workspaces WHERE workspace_id = 'workspace_01'",
    )
    .get() as { readonly projectId: string };
  database
    .prepare(
      `INSERT INTO holds(hold_id, reason, running, state, revision, created_at, updated_at)
       VALUES (?, ?, 'keep', 'released', 2, ?, ?)`,
    )
    .run(holdId, reason, at(placed), at(released));
  database
    .prepare(
      "INSERT INTO hold_targets(hold_id, target_kind, target_id, position) VALUES (?, 'project', ?, 0)",
    )
    .run(holdId, projectId);
};

/** The note text of the one resume a start queued. */
const noteOf = (outcomes: readonly AutoResumeOutcome[]): unknown => {
  const [outcome] = outcomes;
  if (outcome?.outcome !== "resumed") throw new Error("Expected a resume.");
  return turnRow(outcome.resumeTurnId)?.text;
};

/** A person approves or answers the request at `minute`. */
const decide = (
  approval: ReturnType<typeof openApproval>,
  minute: number,
  answer?: string,
) =>
  respondToApproval(database, {
    actorId,
    method: "approval.respond",
    now: at(minute),
    parameters: {
      approvalId: approval.approvalId,
      commandId: `command_decide_${approval.approvalId}`,
      ...(answer === undefined
        ? { decision: "approve" as const }
        : { answer, decision: "answer" as const }),
      requestDigest: approval.requestDigest,
    },
  });

/** What the Node runs after the decision: the resume of the cut turn. */
const resumeAt = (minute: number, turnId: string, limit = LIMIT) =>
  resumeWaitingTurn(
    database,
    { limit, recordedAt: at(minute), turnId },
    sendAsNode(at(minute)),
  );

const waitOn = (
  minute: number,
  request: typeof asking | typeof opening = opening,
) => {
  const cutId = startWork(minute);
  const approval = openApproval(
    database,
    request(cutId, `approval_wait_${String(minute)}`),
    { expiresAt: at(minute + 120), now: at(minute + 1) },
  );
  restart(minute + 4);
  return { approval, cutId };
};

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
      text: resumeNote({
        actions: [],
        answered: [],
        limit: LIMIT,
        resumeNumber: 1,
        stop: "unplanned",
      }),
    });
    expect(
      database
        .prepare(
          "SELECT actor_id AS actorId FROM command_receipts WHERE command_id = ?",
        )
        .get(autoResumeCommandId(cutId)),
    ).toEqual({ actorId: "node" });
  });

  it("says in the note that an update restarted the busy Node when its hold went ahead with the turn running", () => {
    startWork(1);
    seedReleasedHold({ placed: 2, released: 3 });

    expect(noteOf(restart(5))).toBe(
      resumeNote({
        actions: [],
        answered: [],
        limit: LIMIT,
        resumeNumber: 1,
        stop: "update",
      }),
    );
  });

  it.each([
    {
      hold: { placed: 2, reason: "Maintenance", released: 3 },
      what: "a hold for another reason",
    },
    {
      hold: { placed: 0, released: 0.5 },
      what: "an update hold placed before the turn began",
    },
    {
      hold: { placed: 2, released: 3 },
      restartAt: 13.1,
      what: "an update hold released more than 10 minutes before the start",
    },
  ])(
    "keeps the unplanned stop in the note after $what",
    ({ hold, restartAt = 5 }) => {
      startWork(1);
      seedReleasedHold(hold);

      expect(noteOf(restart(restartAt))).toBe(
        resumeNote({
          actions: [],
          answered: [],
          limit: LIMIT,
          resumeNumber: 1,
          stop: "unplanned",
        }),
      );
    },
  );

  it("resumes a turn the stop cut once, however often the check runs", () => {
    const cutId = startWork(1);
    restart(5);
    const turns = turnCount();

    const again = queueAt(5);

    expect(again).toEqual([queuedBehind(cutId, "written_since")]);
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

  it("puts the note ahead of a message a person queued behind the cut turn, which then runs unchanged", () => {
    const cutId = startWork(1);
    const followUpId = queueFollowUp(2);

    const outcomes = restart(5);
    const [outcome] = outcomes;
    if (outcome?.outcome !== "resumed") throw new Error("Expected a resume.");

    expect(outcomes).toEqual([resumed(cutId, outcome.resumeTurnId)]);
    expect(queueOrder()).toEqual([cutId, outcome.resumeTurnId, followUpId]);
    expect(noteOf(outcomes)).toEqual(
      expect.stringContaining("Maia automatic resume 1 of"),
    );
    expect(turnRow(followUpId)).toMatchObject({
      state: "queued",
      text: "Also update the docs.",
    });
    takeUp(5);
    expect(turnRow(outcome.resumeTurnId)).toMatchObject({
      state: "dispatching",
    });
  });

  it("lets a message queued behind the cut turn run as written when no note may go, and reports that the Session goes on", () => {
    const cutId = startWork(1);
    queueFollowUp(2);

    expect(restart(5, 0)).toEqual([queuedBehind(cutId, "limit_reached")]);
    expect(turnCount()).toBe(2);
  });

  it("lets a message queued behind a cut turn that waits for a person run as written, and keeps the request open", () => {
    const cutId = startWork(1);
    openApproval(database, opening(cutId, "approval_pending_02"), {
      expiresAt: at(120),
      now: at(2),
    });
    const followUpId = queueFollowUp(3);

    expect(restart(5)).toEqual([queuedBehind(cutId, "waiting_on_person")]);
    expect(queueOrder()).toEqual([cutId, followUpId]);
    expect(approvalStatus("approval_pending_02")).toBe("pending");
  });

  it("leaves a cut turn alone when a later turn is not queued", () => {
    startWork(1);
    const laterId = queueFollowUp(2);
    database
      .prepare(
        "UPDATE session_turns SET state = 'failed', failure_reason = 'runtime_failed' WHERE turn_id = ?",
      )
      .run(laterId);

    expect(restart(5)).toEqual([]);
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

  it("does not resume while an approval waits for a person, and keeps it open", () => {
    const cutId = startWork(1);
    openApproval(database, opening(cutId, "approval_pending_01"), {
      expiresAt: at(120),
      now: at(2),
    });

    expect(restart(5)).toEqual([skipped(cutId, "waiting_on_person")]);
    expect(turnCount()).toBe(1);
    expect(approvalStatus("approval_pending_01")).toBe("pending");
  });

  it("closes the request of a Session already at its cap, as before", () => {
    const cutId = startWork(1);
    openApproval(database, opening(cutId, "approval_capped_01"), {
      expiresAt: at(120),
      now: at(2),
    });

    expect(restart(5, 0)).toEqual([skipped(cutId, "limit_reached")]);
  });

  it("does not resume while a question waits for a person", () => {
    const cutId = startWork(1);
    openApproval(database, asking(cutId, "approval_question_01"), {
      expiresAt: at(120),
      now: at(2),
    });

    expect(restart(5)).toEqual([skipped(cutId, "waiting_on_person")]);
    expect(turnCount()).toBe(1);
  });

  it("still marks a turn an earlier start left waiting, so a later start keeps its request open", () => {
    const cutId = startWork(1);
    openApproval(database, opening(cutId, "approval_pending_03"), {
      expiresAt: at(120),
      now: at(2),
    });
    restart(5);

    expect(restart(9)).toEqual([skipped(cutId, "waiting_on_person")]);
    expect(turnCount()).toBe(1);
  });

  it("leaves a request that expired before the check out of the note", () => {
    const cutId = startWork(1);
    openApproval(database, opening(cutId, "approval_expired_01"), {
      expiresAt: at(4),
      now: at(2),
    });

    const [outcome] = restart(5);

    if (outcome?.outcome !== "resumed") throw new Error("Expected a resume.");
    expect(turnRow(outcome.resumeTurnId)?.text).toBe(
      resumeNote({
        actions: [],
        answered: [],
        limit: LIMIT,
        resumeNumber: 1,
        stop: "unplanned",
      }),
    );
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

  describe("a person's answer to the request a cut turn waited on", () => {
    it("resumes with a note that names the answer and asks for the same request", () => {
      const { approval, cutId } = waitOn(1);
      decide(approval, 10);

      const outcome = resumeAt(10, cutId);

      if (outcome?.outcome !== "resumed") throw new Error("Expected a resume.");
      const text = String(turnRow(outcome.resumeTurnId)?.text);
      expect(text).toBe(
        resumeNote({
          actions: [],
          answered: [{ kind: "command", summary: "git push origin feature" }],
          limit: LIMIT,
          resumeNumber: 1,
          stop: "unplanned",
        }),
      );
      expect(turnRow(outcome.resumeTurnId)?.commandId).toBe(
        autoResumeCommandId(cutId),
      );
    });

    it("resumes on the answer to a question", () => {
      const { approval, cutId } = waitOn(1, asking);
      decide(approval, 10, "Blue");

      expect(resumeAt(10, cutId)?.outcome).toBe("resumed");
    });

    it("resumes a cut turn once, however often a person answers", () => {
      const { approval, cutId } = waitOn(1);
      decide(approval, 10);
      resumeAt(10, cutId);

      expect(resumeAt(11, cutId)).toBeUndefined();
      expect(turnCount()).toBe(2);
    });

    it("waits for the last open request of the turn", () => {
      const { approval, cutId } = waitOn(1);
      const second = openApproval(
        database,
        { ...opening(cutId, "approval_wait_second"), summary: "npm publish" },
        { expiresAt: at(120), now: at(2) },
      );
      decide(approval, 10);

      expect(resumeAt(10, cutId)).toEqual(skipped(cutId, "waiting_on_person"));
      decide(second, 11);
      expect(resumeAt(11, cutId)?.outcome).toBe("resumed");
    });

    it("counts toward the hourly cap", () => {
      startWork(1);
      const [first] = restart(2);
      if (first?.outcome !== "resumed") throw new Error("Expected a resume.");
      takeUp(2);
      const approval = openApproval(
        database,
        opening(first.resumeTurnId, "approval_after_resume"),
        { expiresAt: at(120), now: at(3) },
      );
      restart(6);
      decide(approval, 10);

      expect(resumeAt(10, first.resumeTurnId, 1)).toEqual(
        skipped(first.resumeTurnId, "limit_reached"),
      );
    });

    it("still resumes a cut turn that waited on nobody, as before", () => {
      const cutId = startWork(1);

      expect(restart(5)).toEqual([resumed(cutId, queueOrder()[1] as string)]);
    });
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
        answered: [],
        limit: LIMIT,
        resumeNumber: 1,
        stop: "unplanned",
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

/** A parent with wakes on, and the Session under test as its child. */
const linkParent = (): string => {
  const parent = makeTestSession(database, "_parent", {
    wakeOnChildSettle: true,
  });
  database
    .prepare(
      `INSERT INTO session_delegations(child_session_id, parent_session_id,
        bound_host_authority, created_at) VALUES (?, ?, 0, ?)`,
    )
    .run(sessionId, parent, at(0));
  return parent;
};

/** Each wake of the parent: the child turn it names, its outcome and refusal code. */
const wakes = (): readonly unknown[] =>
  database
    .prepare(
      `SELECT json_extract(detail_json, '$.childTurnId') AS turnId, outcome,
        COALESCE(refusal_code, '') AS refusalCode
      FROM trigger_fires ORDER BY rowid`,
    )
    .all()
    .map((row) => ({ ...row }));

describe("the parent of a Session whose turn a stop cut", () => {
  it("refuses the wake of a cut turn it resumes, so the parent wakes when the note's turn ends instead", () => {
    linkParent();
    const cutId = startWork(1);

    const [outcome] = restart(5);

    if (outcome?.outcome !== "resumed") throw new Error("Expected a resume.");
    expect(wakes()).toEqual([
      { outcome: "refused", refusalCode: TURN_RESUMED_CODE, turnId: cutId },
    ]);
    takeUp(6);
    markTurnRunning(
      database,
      { runtimeTurnId: "runtime_turn_note", turnId: outcome.resumeTurnId },
      at(6),
    );
    completeTurn(
      database,
      { responseText: "Done.", turnId: outcome.resumeTurnId },
      at(7),
    );
    expect(wakes()).toEqual([
      { outcome: "refused", refusalCode: TURN_RESUMED_CODE, turnId: cutId },
      { outcome: "pending", refusalCode: "", turnId: outcome.resumeTurnId },
    ]);
  });

  it("keeps the wake of a cut turn no note resumes", () => {
    linkParent();
    const cutId = startWork(1);

    expect(restart(5, 0)).toEqual([skipped(cutId, "limit_reached")]);
    expect(wakes()).toEqual([
      { outcome: "pending", refusalCode: "", turnId: cutId },
    ]);
  });

  it("keeps the wake of a cut turn whose queued message runs without a note", () => {
    linkParent();
    const cutId = startWork(1);
    queueFollowUp(2);

    expect(restart(5, 0)).toEqual([queuedBehind(cutId, "limit_reached")]);
    expect(wakes()).toEqual([
      { outcome: "pending", refusalCode: "", turnId: cutId },
    ]);
  });
});
