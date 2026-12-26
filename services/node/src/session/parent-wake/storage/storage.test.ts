import type { DatabaseSync } from "node:sqlite";

import { Schema } from "effect";
import { describe, expect, it } from "vitest";

import { closeApproval, openApproval } from "../../../approval/index.js";
import { makeSessionTestDatabase } from "../../../testing/database/index.js";
import { makeReadySession } from "../../../testing/seeds/index.js";
import { readSession } from "../../storage/index.js";
import {
  claimNextQueuedTurn,
  failTurn,
  markTurnRunning,
  sendTurn,
  turnSendRequestDigest,
} from "../../turn/storage/index.js";

import {
  APPROVAL_SETTLED_CODE,
  assignChildWakeBatches,
  listPendingChildWakes,
  MAX_WAITING_CHILD_WAKES,
  recordChildWake,
  refuseSettledApprovalWakes,
  settleChildWake,
} from "./index.js";

const AT = "2026-08-10T08:00:10.000Z";
const LATER = "2026-08-10T08:00:20.000Z";
const EXPIRES = "2026-08-10T09:00:10.000Z";

const linkChild = (database: DatabaseSync, child: string, parent: string) =>
  database
    .prepare(
      `INSERT INTO session_delegations(child_session_id, parent_session_id,
        bound_host_authority, created_at) VALUES (?, ?, 0, ?)`,
    )
    .run(child, parent, AT);

/** A parent, a child linked to it when `linked`, and the parent's opt-in when `optIn`. */
const makeFamily = (options: {
  readonly linked: boolean;
  readonly optIn: boolean;
}) => {
  const database = makeSessionTestDatabase();
  const parent = makeReadySession(database, "", {
    wakeOnChildSettle: options.optIn,
  });
  const child = makeReadySession(database, "_child");
  if (options.linked) linkChild(database, child, parent);
  return { child, database, parent };
};

/** `count` more children of `parent`, each its own Session. */
const addChildren = (
  database: DatabaseSync,
  parent: string,
  count: number,
): readonly string[] =>
  Array.from({ length: count }, (_, index) => {
    const child = makeReadySession(database, `_more_${String(index)}`);
    linkChild(database, child, parent);
    return child;
  });

let turnCount = 0;

/** Queues one child turn and fails it; returns the turn's ID. */
const failChildTurn = (database: DatabaseSync, child: string): string => {
  turnCount += 1;
  const parameters = {
    commandId: `command_child_${String(turnCount)}`,
    expectedRevision: readSession(database, child).revision,
    input: { text: "Work", type: "text" },
    sessionId: child,
  } as const;
  const { turn } = sendTurn(
    database,
    {
      actorId: "actor_local_user",
      parameters,
      requestDigest: turnSendRequestDigest(parameters),
    },
    AT,
  );
  claimNextQueuedTurn(database, child, AT);
  markTurnRunning(
    database,
    { runtimeTurnId: `runtime_${String(turnCount)}`, turnId: turn.id },
    AT,
  );
  failTurn(
    database,
    { reason: "runtime_exited", state: "outcome-unknown", turnId: turn.id },
    AT,
  );
  return turn.id;
};

/** Opens a question or a command approval for the child; returns its ID. */
const ask = (
  database: DatabaseSync,
  child: string,
  kind: "command" | "question",
): string => {
  turnCount += 1;
  const approvalId = `approval_${String(turnCount)}`;
  openApproval(
    database,
    {
      approvalId,
      executor: "codex-cli",
      forSessionOffered: false,
      kind,
      sessionId: child,
      summary: "Which branch?",
      turnId: "turn_x",
      workspaceId: "workspace_01",
      ...(kind === "question"
        ? {
            options: [
              { label: "main", optionId: "option_1" },
              { label: "next", optionId: "option_2" },
            ],
          }
        : {}),
    },
    { expiresAt: EXPIRES, now: AT },
  );
  return approvalId;
};

const outcomeRow = Schema.Struct({
  outcome: Schema.String,
  reason: Schema.String,
  refusalCode: Schema.String,
});

/** Each wake's reason, outcome and refusal code, the empty string for none. */
const outcomes = (database: DatabaseSync) =>
  database
    .prepare(
      `SELECT json_extract(detail_json, '$.reason') AS reason, outcome,
        COALESCE(refusal_code, '') AS refusalCode
      FROM trigger_fires ORDER BY rowid`,
    )
    .all()
    .map((row) => Schema.decodeUnknownSync(outcomeRow)(row));

/** The batches a sender pass lists, after naming them. */
const batches = (database: DatabaseSync, afterRowId = 0) => {
  assignChildWakeBatches(database);
  return listPendingChildWakes(database, afterRowId);
};

describe("parent wake records", () => {
  it("records nothing for a child without a parent or under a parent that did not opt in", () => {
    [
      { linked: false, optIn: true },
      { linked: true, optIn: false },
    ].forEach((options) => {
      const { child, database } = makeFamily(options);
      failChildTurn(database, child);
      ask(database, child, "question");
      expect(outcomes(database)).toEqual([]);
      database.close();
    });
  });

  it("records a child's question and approval as wakes of its parent", () => {
    const { child, database, parent } = makeFamily({
      linked: true,
      optIn: true,
    });
    const [other = ""] = addChildren(database, parent, 1);
    const question = ask(database, child, "question");
    const approval = ask(database, other, "command");
    expect(batches(database)).toEqual([
      {
        batchKey: question,
        parentSessionId: parent,
        rowId: 1,
        wakes: [
          { approvalId: question, childSessionId: child, reason: "question" },
          { approvalId: approval, childSessionId: other, reason: "approval" },
        ],
      },
    ]);
    database.close();
  });

  it("records the same approval once", () => {
    const { child, database } = makeFamily({ linked: true, optIn: true });
    const approvalId = ask(database, child, "question");
    recordChildWake(database, {
      approvalId,
      childSessionId: child,
      reason: "question",
      recordedAt: LATER,
    });
    expect(outcomes(database)).toEqual([
      { outcome: "pending", reason: "question", refusalCode: "" },
    ]);
    database.close();
  });

  it("coalesces a child's next event while a wake of that child waits", () => {
    const { child, database } = makeFamily({ linked: true, optIn: true });
    failChildTurn(database, child);
    ask(database, child, "question");
    failChildTurn(database, child);
    expect(outcomes(database)).toEqual([
      { outcome: "pending", reason: "turn", refusalCode: "" },
      { outcome: "coalesced", reason: "question", refusalCode: "" },
      { outcome: "coalesced", reason: "turn", refusalCode: "" },
    ]);
    database.close();
  });

  it("caps the waiting wakes of every reason together", () => {
    const { child, database, parent } = makeFamily({
      linked: true,
      optIn: true,
    });
    const [second = "", third = "", fourth = "", fifth = ""] = addChildren(
      database,
      parent,
      MAX_WAITING_CHILD_WAKES,
    );
    failChildTurn(database, child);
    ask(database, second, "question");
    ask(database, third, "command");
    failChildTurn(database, fourth);
    ask(database, fifth, "question");
    expect(outcomes(database).map(({ outcome }) => outcome)).toEqual([
      ...Array.from({ length: MAX_WAITING_CHILD_WAKES }, () => "pending"),
      "capped",
    ]);
    expect(batches(database).map(({ wakes }) => wakes.length)).toEqual([
      MAX_WAITING_CHILD_WAKES,
    ]);
    database.close();
  });

  it("refuses the wake of a question settled before it went", () => {
    const { child, database } = makeFamily({ linked: true, optIn: true });
    const approvalId = ask(database, child, "question");
    closeApproval(database, {
      approvalId,
      now: LATER,
      reason: "turn_ended",
      status: "cancelled",
    });
    refuseSettledApprovalWakes(database, LATER);
    expect(outcomes(database)).toEqual([
      {
        outcome: "refused",
        reason: "question",
        refusalCode: APPROVAL_SETTLED_CODE,
      },
    ]);
    expect(batches(database)).toEqual([]);
    database.close();
  });

  it("leaves a settled request in a named batch to its batch, which settles whole", () => {
    const { child, database, parent } = makeFamily({
      linked: true,
      optIn: true,
    });
    const [other = ""] = addChildren(database, parent, 1);
    const question = ask(database, child, "question");
    failChildTurn(database, other);
    expect(batches(database).map(({ wakes }) => wakes.length)).toEqual([2]);
    closeApproval(database, {
      approvalId: question,
      now: LATER,
      reason: "turn_ended",
      status: "cancelled",
    });
    refuseSettledApprovalWakes(database, LATER);
    expect(batches(database).map(({ wakes }) => wakes.length)).toEqual([2]);
    settleChildWake(database, {
      batchKey: question,
      recordedAt: LATER,
      refusalCode: "session_paused",
    });
    expect(outcomes(database).map(({ refusalCode }) => refusalCode)).toEqual([
      "session_paused",
      "session_paused",
    ]);
    database.close();
  });

  it("keeps a named batch as it is and puts newer wakes in the next one", () => {
    const { child, database, parent } = makeFamily({
      linked: true,
      optIn: true,
    });
    const [other = ""] = addChildren(database, parent, 1);
    const first = failChildTurn(database, child);
    expect(batches(database).map(({ batchKey }) => batchKey)).toEqual([first]);
    failChildTurn(database, other);
    expect(batches(database)).toEqual([
      expect.objectContaining({ batchKey: first, wakes: [expect.anything()] }),
    ]);
    settleChildWake(database, {
      batchKey: first,
      recordedAt: AT,
      refusalCode: "session_paused",
    });
    expect(batches(database)).toEqual([
      expect.objectContaining({
        wakes: [expect.objectContaining({ childSessionId: other })],
      }),
    ]);
    database.close();
  });

  it("lists the batches after a row first, then wraps to the first ones", () => {
    const database = makeSessionTestDatabase();
    Array.from({ length: 3 }, (_, index) => {
      const parent = makeReadySession(
        database,
        index === 0 ? "" : `_parent_${String(index)}`,
        { wakeOnChildSettle: true },
      );
      const child = makeReadySession(database, `_child_${String(index)}`);
      linkChild(database, child, parent);
      return failChildTurn(database, child);
    });
    expect(batches(database, 1).map(({ rowId }) => rowId)).toEqual([2, 3, 1]);
    expect(batches(database, 3).map(({ rowId }) => rowId)).toEqual([1, 2, 3]);
    database.close();
  });

  it("settles a pending batch once, with the refusal code, and leaves a capped wake", () => {
    const { child, database, parent } = makeFamily({
      linked: true,
      optIn: true,
    });
    const others = addChildren(database, parent, MAX_WAITING_CHILD_WAKES);
    const first = failChildTurn(database, child);
    others.forEach((other) => failChildTurn(database, other));
    batches(database);
    settleChildWake(database, {
      batchKey: first,
      recordedAt: AT,
      refusalCode: "session_paused",
    });
    settleChildWake(database, {
      batchKey: first,
      recordedAt: AT,
      refusalCode: "other_code",
    });
    expect(outcomes(database).map(({ refusalCode }) => refusalCode)).toEqual([
      ...Array.from(
        { length: MAX_WAITING_CHILD_WAKES },
        () => "session_paused",
      ),
      "",
    ]);
    expect(outcomes(database).at(-1)?.outcome).toBe("capped");
    database.close();
  });
});
