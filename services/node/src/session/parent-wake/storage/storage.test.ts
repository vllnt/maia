import type { DatabaseSync } from "node:sqlite";

import { Schema } from "effect";
import { describe, expect, it } from "vitest";

import { makeSessionTestDatabase } from "../../../testing/database.js";
import { makeReadySession } from "../../../testing/ready-session.js";
import { readSession } from "../../storage/index.js";
import {
  claimNextQueuedTurn,
  failTurn,
  markTurnRunning,
  sendTurn,
  turnSendRequestDigest,
} from "../../turn/storage/index.js";

import {
  listPendingChildWakes,
  MAX_WAITING_CHILD_WAKES,
  settleChildWake,
} from "./index.js";

const AT = "2026-08-10T08:00:10.000Z";

/** A parent, a child linked to it when `linked`, and the parent's opt-in when `optIn`. */
const makeFamily = (options: {
  readonly linked: boolean;
  readonly optIn: boolean;
}) => {
  const database = makeSessionTestDatabase();
  const parent = makeReadySession(
    database,
    "",
    options.optIn ? { wakeOnChildSettle: true } : {},
  );
  const child = makeReadySession(database, "_child");
  if (options.linked)
    database
      .prepare(
        `INSERT INTO session_delegations(child_session_id, parent_session_id,
          bound_host_authority, created_at) VALUES (?, ?, 0, ?)`,
      )
      .run(child, parent, AT);
  return { child, database, parent };
};

/** Queues one child turn and fails it; returns the turn's ID. */
const failChildTurn = (
  database: DatabaseSync,
  child: string,
  index: number,
): string => {
  const parameters = {
    commandId: `command_child_${String(index)}`,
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
    { runtimeTurnId: `runtime_${String(index)}`, turnId: turn.id },
    AT,
  );
  failTurn(
    database,
    { reason: "runtime_exited", state: "outcome-unknown", turnId: turn.id },
    AT,
  );
  return turn.id;
};

const outcomeRow = Schema.Struct({
  outcome: Schema.String,
  refusalCode: Schema.String,
});

/** Each wake's outcome and refusal code, the empty string for none. */
const outcomes = (database: DatabaseSync) =>
  database
    .prepare(
      `SELECT outcome, COALESCE(refusal_code, '') AS refusalCode
      FROM session_child_wakes ORDER BY rowid`,
    )
    .all()
    .map((row) => Schema.decodeUnknownSync(outcomeRow)(row));

describe("parent wake records", () => {
  it("records nothing for a child without a parent or under a parent that did not opt in", () => {
    [
      { linked: false, optIn: true },
      { linked: true, optIn: false },
    ].forEach((options) => {
      const { child, database } = makeFamily(options);
      failChildTurn(database, child, 1);
      expect(outcomes(database)).toEqual([]);
      database.close();
    });
  });

  it("records each ended turn once, pending up to the cap and capped past it", () => {
    const { child, database, parent } = makeFamily({
      linked: true,
      optIn: true,
    });
    const turns = Array.from(
      { length: MAX_WAITING_CHILD_WAKES + 1 },
      (_, index) => failChildTurn(database, child, index),
    );
    expect(listPendingChildWakes(database, 0)).toEqual(
      turns.slice(0, MAX_WAITING_CHILD_WAKES).map((childTurnId, index) => ({
        childSessionId: child,
        childTurnId,
        parentSessionId: parent,
        rowId: index + 1,
        state: "outcome-unknown",
      })),
    );
    expect(outcomes(database).at(-1)).toEqual({
      outcome: "capped",
      refusalCode: "",
    });
    database.close();
  });

  it("lists the pending wakes after a row first, then wraps to the first ones", () => {
    const { child, database } = makeFamily({ linked: true, optIn: true });
    Array.from({ length: MAX_WAITING_CHILD_WAKES }, (_, index) =>
      failChildTurn(database, child, index),
    );
    expect(
      listPendingChildWakes(database, 2).map(({ rowId }) => rowId),
    ).toEqual([3, 4, 1, 2]);
    expect(
      listPendingChildWakes(database, MAX_WAITING_CHILD_WAKES).map(
        ({ rowId }) => rowId,
      ),
    ).toEqual([1, 2, 3, 4]);
    database.close();
  });

  it("settles a pending wake once, with the refusal code, and leaves a capped one", () => {
    const { child, database } = makeFamily({ linked: true, optIn: true });
    const turns = Array.from(
      { length: MAX_WAITING_CHILD_WAKES + 1 },
      (_, index) => failChildTurn(database, child, index),
    );
    const first = turns.at(0) ?? "";
    const capped = turns.at(-1) ?? "";
    settleChildWake(database, {
      childTurnId: first,
      recordedAt: AT,
      refusalCode: "session_paused",
    });
    settleChildWake(database, {
      childTurnId: first,
      recordedAt: AT,
      refusalCode: "other_code",
    });
    settleChildWake(database, {
      childTurnId: capped,
      recordedAt: AT,
      refusalCode: "session_paused",
    });
    expect(outcomes(database)[0]).toEqual({
      outcome: "refused",
      refusalCode: "session_paused",
    });
    expect(outcomes(database).at(-1)?.outcome).toBe("capped");
    database.close();
  });
});
