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
} from "../../testing/database/index.js";
import { makeReadySession as makeTestSession } from "../../testing/seeds/index.js";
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
  continueCutTurn,
  failTurn,
  markTurnRunning,
  prepareTurnInterrupt,
  reconcileInFlightTurns,
  requireContinuableSession,
  rewriteResumeText,
  sendTurn,
  turnInterruptRequestDigest,
  turnSendRequestDigest,
} from "../turn/storage/index.js";

import {
  type AutoResumeOutcome,
  queueResumesAfterStop,
  type ResumeSender,
  resumeWaitingTurn,
  type ResumeWriters,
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

/** The runtime takes the oldest queued turn, as it does after a start, and answers the text it gets. */
const takeUp = (minute: number): string | undefined =>
  claimNextQueuedTurn(database, sessionId, at(minute))?.input.text;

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

/** The Node's writers: a cut turn continues through turn storage as the Node. */
const writersAt = (recordedAt: string): ResumeWriters => ({
  continueTurn: ({ sessionId: target, text, turnId }) => {
    requireContinuableSession(database, {
      actorId: AUTO_RESUME_ACTOR_ID,
      recordedAt,
      sessionId: target,
    });
    continueCutTurn(database, { text, turnId }, recordedAt);
  },
  rewriteNote: (input) => rewriteResumeText(database, input),
  send: sendAsNode(recordedAt),
});

/** The check a Node start runs before it settles the cut turns, at `minute`. */
const queueAt = (minute: number, limit = LIMIT) =>
  queueResumesAfterStop(
    database,
    { limit, recordedAt: at(minute) },
    writersAt(at(minute)),
  );

/** One Node start after a hard stop: it continues the cut turns it may, then settles the rest. */
const restart = (
  minute: number,
  limit = LIMIT,
): readonly AutoResumeOutcome[] => {
  const outcomes = queueAt(minute, limit);
  reconcileInFlightTurns(database, at(minute));
  return outcomes;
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
      `SELECT state, command_id AS commandId, input_text AS text,
         resume_text AS resumeText FROM session_turns WHERE turn_id = ?`,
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

/** The note of the one resume a start wrote: the cut turn's own, or a note turn's input. */
const noteOf = (outcomes: readonly AutoResumeOutcome[]): unknown => {
  const [outcome] = outcomes;
  if (outcome?.outcome !== "resumed") throw new Error("Expected a resume.");
  const row = turnRow(outcome.resumeTurnId);
  return row?.resumeText ?? row?.text;
};

/** The note the cut turn continued with, read back from its row. */
const resumeTextOf = (turnId: string): unknown => turnRow(turnId)?.resumeText;

const NOTE = (resumeNumber = 1) =>
  resumeNote({
    actions: [],
    answered: [],
    limit: LIMIT,
    resumeNumber,
    stop: "unplanned",
  });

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
    writersAt(at(minute)),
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
  it("continues the turn the stop cut as itself, with a note for its runtime", () => {
    const cutId = startWork(1);

    expect(restart(5)).toEqual([resumed(cutId, cutId)]);
    expect(turnCount()).toBe(1);
    expect(turnRow(cutId)).toEqual({
      commandId: "command_work_1",
      resumeText: NOTE(),
      state: "queued",
      text: "Refactor the parser.",
    });
    expect(
      database
        .prepare(
          "SELECT turn_id AS turnId, resumed_at AS resumedAt FROM session_turn_resumes",
        )
        .all(),
    ).toEqual([{ resumedAt: at(5), turnId: cutId }]);
    expect(takeUp(6)).toBe(NOTE());
    expect(turnRow(cutId)).toMatchObject({ state: "dispatching" });
  });

  it("marks the claim of the continued turn as resumed, so its runtime sends the note as a new message", () => {
    const firstId = queueFollowUp(1);
    const first = claimNextQueuedTurn(database, sessionId, at(1));
    expect(first?.id).toBe(firstId);
    expect(first).not.toHaveProperty("resumed");

    restart(5);
    expect(claimNextQueuedTurn(database, sessionId, at(6))).toMatchObject({
      id: firstId,
      input: { text: NOTE() },
      resumed: "node_restart",
    });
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

    expect(again).toEqual([]);
    expect(turnCount()).toBe(turns);
    expect(turnRow(cutId)).toMatchObject({ state: "queued" });
  });

  it("resumes three times an hour and leaves the fourth stop for a person", () => {
    const cutId = startWork(1);

    const results = [10, 20, 30, 40].map((minute) => {
      const [outcome] = restart(minute);
      const note = String(resumeTextOf(cutId)).split("\n")[0];
      takeUp(minute);
      return { note, outcome: outcome?.outcome };
    });

    expect(results).toEqual([
      {
        note: "Maia Node restarted, turn resumed: automatic resume 1 of 3 allowed in the last hour.",
        outcome: "resumed",
      },
      {
        note: "Maia Node restarted, turn resumed: automatic resume 2 of 3 allowed in the last hour.",
        outcome: "resumed",
      },
      {
        note: "Maia Node restarted, turn resumed: automatic resume 3 of 3 allowed in the last hour.",
        outcome: "resumed",
      },
      {
        note: "Maia Node restarted, turn resumed: automatic resume 3 of 3 allowed in the last hour.",
        outcome: "skipped",
      },
    ]);
    expect(turnCount()).toBe(1);
    expect(turnRow(cutId)).toMatchObject({ state: "outcome-unknown" });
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
          "SELECT resume_text AS text FROM session_turns ORDER BY sequence DESC LIMIT 1",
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

  it("continues the cut turn ahead of a message a person queued behind it, which then runs unchanged", () => {
    const cutId = startWork(1);
    const followUpId = queueFollowUp(2);

    expect(restart(5)).toEqual([resumed(cutId, cutId)]);
    expect(queueOrder()).toEqual([cutId, followUpId]);
    expect(takeUp(5)).toBe(NOTE());
    expect(turnRow(followUpId)).toMatchObject({
      state: "queued",
      text: "Also update the docs.",
    });
  });

  it("lets a message queued behind the cut turn run as written when no note may go, and reports that the Session goes on", () => {
    const cutId = startWork(1);
    queueFollowUp(2);

    expect(restart(5, 0)).toEqual([queuedBehind(cutId, "limit_reached")]);
    expect(turnCount()).toBe(2);
  });

  it("holds a message queued behind a cut turn that waits for a person, and keeps the request open", () => {
    const cutId = startWork(1);
    openApproval(database, opening(cutId, "approval_pending_02"), {
      expiresAt: at(120),
      now: at(2),
    });
    const followUpId = queueFollowUp(3);

    expect(restart(5)).toEqual([queuedBehind(cutId, "waiting_on_person")]);
    expect(queueOrder()).toEqual([cutId, followUpId]);
    expect(approvalStatus("approval_pending_02")).toBe("pending");
    expect(takeUp(6)).toBeUndefined();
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

  it("continues a turn whose approval waits for a person, but holds it in its queue, and keeps the request open", () => {
    const cutId = startWork(1);
    openApproval(database, opening(cutId, "approval_pending_01"), {
      expiresAt: at(120),
      now: at(2),
    });

    expect(restart(5)).toEqual([skipped(cutId, "waiting_on_person")]);
    expect(turnCount()).toBe(1);
    expect(approvalStatus("approval_pending_01")).toBe("pending");
    expect(turnRow(cutId)).toMatchObject({ state: "queued" });
    expect(takeUp(6)).toBeUndefined();
  });

  it("closes the request of a Session already at its cap, as before", () => {
    const cutId = startWork(1);
    openApproval(database, opening(cutId, "approval_capped_01"), {
      expiresAt: at(120),
      now: at(2),
    });

    expect(restart(5, 0)).toEqual([skipped(cutId, "limit_reached")]);
  });

  it("holds a continued turn while a question waits for a person", () => {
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

    expect(restart(5)).toEqual([resumed(cutId, cutId)]);
    expect(resumeTextOf(cutId)).toBe(NOTE());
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

      expect(resumeAt(10, cutId)).toEqual(resumed(cutId, cutId));
      const note = resumeNote({
        actions: [],
        answered: [{ kind: "command", summary: "git push origin feature" }],
        limit: LIMIT,
        resumeNumber: 1,
        stop: "unplanned",
      });
      expect(resumeTextOf(cutId)).toBe(note);
      expect(takeUp(10)).toBe(note);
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
      expect(turnCount()).toBe(1);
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

    it("counts toward the hourly cap, for a turn an older Node settled as cut", () => {
      const cutId = startWork(1);
      restart(2);
      takeUp(2);
      const approval = openApproval(
        database,
        opening(cutId, "approval_after_resume"),
        { expiresAt: at(120), now: at(3) },
      );
      reconcileInFlightTurns(database, at(6));
      decide(approval, 10);

      expect(resumeAt(10, cutId, 1)).toEqual(skipped(cutId, "limit_reached"));
    });

    it("gives a turn an older Node settled as cut a note turn, once a person answers", () => {
      const cutId = startWork(1);
      const approval = openApproval(
        database,
        opening(cutId, "approval_settled_01"),
        { expiresAt: at(120), now: at(2) },
      );
      reconcileInFlightTurns(database, at(4));
      decide(approval, 10);

      const outcome = resumeAt(10, cutId);

      if (outcome?.outcome !== "resumed") throw new Error("Expected a resume.");
      expect(outcome.resumeTurnId).not.toBe(cutId);
      expect(turnRow(outcome.resumeTurnId)).toMatchObject({
        commandId: autoResumeCommandId(cutId),
        state: "queued",
      });
      expect(turnRow(cutId)).toMatchObject({ state: "outcome-unknown" });
      expect(resumeAt(11, cutId)).toBeUndefined();
    });

    it("still resumes a cut turn that waited on nobody, as before", () => {
      const cutId = startWork(1);

      expect(restart(5)).toEqual([resumed(cutId, cutId)]);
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

    expect(restart(5)).toEqual([resumed(cutId, cutId)]);
    const text = String(resumeTextOf(cutId));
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
  it("wakes the parent once, when the continued turn ends", () => {
    linkParent();
    const cutId = startWork(1);

    expect(restart(5)).toEqual([resumed(cutId, cutId)]);
    expect(wakes()).toEqual([]);
    takeUp(6);
    markTurnRunning(
      database,
      { runtimeTurnId: "runtime_turn_continued", turnId: cutId },
      at(6),
    );
    completeTurn(database, { responseText: "Done.", turnId: cutId }, at(7));
    expect(wakes()).toEqual([
      { outcome: "pending", refusalCode: "", turnId: cutId },
    ]);
  });

  it("keeps the wake of a cut turn that does not continue", () => {
    linkParent();
    const cutId = startWork(1);

    expect(restart(5, 0)).toEqual([skipped(cutId, "limit_reached")]);
    expect(wakes()).toEqual([
      { outcome: "pending", refusalCode: "", turnId: cutId },
    ]);
  });

  it("keeps the wake of a cut turn whose queued message runs as written", () => {
    linkParent();
    const cutId = startWork(1);
    queueFollowUp(2);

    expect(restart(5, 0)).toEqual([queuedBehind(cutId, "limit_reached")]);
    expect(wakes()).toEqual([
      { outcome: "pending", refusalCode: "", turnId: cutId },
    ]);
  });
});
