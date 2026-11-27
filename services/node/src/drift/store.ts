import type { DatabaseSync } from "node:sqlite";

import { Schema } from "effect";

import {
  hasUnsettledGoalDrift,
  INBOX_PERSON_PRINCIPAL,
  postInboxItem,
  settleGoalDriftItem,
} from "../inbox/index.js";
import { appendDerivedEvent } from "../storage/journal/index.js";
import { inImmediateTransaction } from "../storage/transaction/index.js";

import {
  type DriftFactsPage,
  readDriftFacts,
  readWatchedHolders,
} from "./facts.js";
import { type DriftFinding, driftStateKey, evaluateDrift } from "./rules.js";

/** The most watched goals one pass reads; the next page follows at once in its own transaction. */
export const MAX_DRIFT_GOALS_PER_SWEEP = 256;

/** Each Session's drift states keep their own journal stream, named by the Session. */
const SESSION_DRIFT_AGGREGATE = "session-drift";

const stateRowSchema = Schema.Struct({
  holderId: Schema.String,
  kind: Schema.Literals(["drift", "stall", "waiting"]),
  rule: Schema.Literals(["D1", "S1", "W1"]),
  sessionId: Schema.String,
});
const decodeStateRows = Schema.decodeUnknownSync(Schema.Array(stateRowSchema));
type StateRow = typeof stateRowSchema.Type;

const readOpenStates = (database: DatabaseSync): Map<string, StateRow> =>
  new Map(
    decodeStateRows(
      database
        .prepare(
          `SELECT session_id AS sessionId, kind, rule, holder_id AS holderId
           FROM session_drift_states`,
        )
        .all(),
    ).map((row) => [driftStateKey(row), row]),
  );

type Change = {
  readonly kind: "drift.raised" | "drift.settled";
  readonly recordedAt: string;
  readonly state: Pick<StateRow, "kind" | "rule" | "sessionId">;
};

const journal = (
  database: DatabaseSync,
  { kind, recordedAt, state }: Change,
): void => {
  appendDerivedEvent(database, {
    aggregateId: state.sessionId,
    aggregateType: SESSION_DRIFT_AGGREGATE,
    kind,
    payloadJson: JSON.stringify({
      kind: state.kind,
      rule: state.rule,
      sessionId: state.sessionId,
    }),
    recordedAt,
  });
};

const raise = (
  database: DatabaseSync,
  finding: DriftFinding,
  now: string,
): void => {
  database
    .prepare(
      `INSERT INTO session_drift_states(session_id, kind, rule, holder_id, raised_at)
       VALUES (?, ?, ?, ?, ?)`,
    )
    .run(finding.sessionId, finding.kind, finding.rule, finding.holderId, now);
  journal(database, { kind: "drift.raised", recordedAt: now, state: finding });
};

const settle = (database: DatabaseSync, state: StateRow, now: string) => {
  database
    .prepare(
      "DELETE FROM session_drift_states WHERE session_id = ? AND kind = ?",
    )
    .run(state.sessionId, state.kind);
  journal(database, { kind: "drift.settled", recordedAt: now, state });
};

export type DriftSweepInput = {
  /** The cursor of the page this pass reads; empty for the first. */
  readonly after: string;
  readonly now: string;
  /** When this Node started, in epoch ms: quiet time before it raises no stall. */
  readonly watchingSince: number;
};

/** Settles each open state that no longer holds under its goal, read in this pass, or whose goal the Node stopped watching; returns them. */
const settleGone = (
  database: DatabaseSync,
  {
    held,
    now,
    page,
  }: {
    readonly held: ReadonlySet<string>;
    readonly now: string;
    readonly page: DriftFactsPage;
  },
): readonly StateRow[] => {
  const read = new Set(page.facts.map(({ holderId }) => holderId));
  const watched = readWatchedHolders(database);
  const gone = [...readOpenStates(database).values()].filter(
    (state) =>
      !held.has(driftStateKey(state)) &&
      (read.has(state.holderId) || !watched.has(state.holderId)),
  );
  gone.forEach((state) => {
    settle(database, state, now);
  });
  return gone;
};

/** The states a person reads in the inbox: a prompt that waits has its own item already. */
const ITEM_KINDS: ReadonlySet<string> = new Set(["drift", "stall"]);

type ItemChanges = {
  readonly gone: readonly StateRow[];
  readonly now: string;
  readonly raised: readonly DriftFinding[];
};

/** The Sessions with a stall or a drift still open. */
const readItemSessions = (database: DatabaseSync): ReadonlySet<string> =>
  new Set(
    [...readOpenStates(database).values()]
      .filter(({ kind }) => ITEM_KINDS.has(kind))
      .map(({ sessionId }) => sessionId),
  );

const postItems = (
  database: DatabaseSync,
  open: ReadonlySet<string>,
  { now, raised }: ItemChanges,
): void => {
  raised
    .filter(
      ({ kind, sessionId }) => ITEM_KINDS.has(kind) && open.has(sessionId),
    )
    .filter(({ sessionId }) => !hasUnsettledGoalDrift(database, sessionId))
    .forEach(({ sessionId }) => {
      postInboxItem(
        database,
        {
          kind: "goal_drift",
          openedAt: now,
          principalId: INBOX_PERSON_PRINCIPAL,
          sessionId,
        },
        now,
      );
    });
};

/**
 * One `goal_drift` item per Session while a stall or a drift holds on it: a
 * raise posts one unless the Session has one unsettled, and the last state
 * to settle settles it.
 */
const syncInboxItems = (database: DatabaseSync, changes: ItemChanges): void => {
  const open = readItemSessions(database);
  postItems(database, open, changes);
  changes.gone
    .filter(
      ({ kind, sessionId }) => ITEM_KINDS.has(kind) && !open.has(sessionId),
    )
    .forEach(({ sessionId }) => {
      settleGoalDriftItem(database, sessionId, changes.now);
    });
};

/**
 * One pass over a page of watched goals, in one transaction. It raises a
 * state that holds and has no row, settles a row whose state no longer
 * holds, and keeps the Session's `goal_drift` inbox item in step. A state stays open across a restart: settling ignores the restart's
 * quiet clock. A pass that changes nothing writes nothing. Returns the next
 * cursor.
 */
export const sweepDriftStates = (
  database: DatabaseSync,
  input: DriftSweepInput,
): string =>
  inImmediateTransaction(database, () => {
    const page = readDriftFacts(database, input.now, {
      after: input.after,
      limit: MAX_DRIFT_GOALS_PER_SWEEP,
    });
    const now = Date.parse(input.now);
    const open = readOpenStates(database);
    const raised = evaluateDrift(page.facts, now, input.watchingSince).filter(
      (finding) => !open.has(driftStateKey(finding)),
    );
    raised.forEach((finding) => {
      raise(database, finding, input.now);
    });
    const held = evaluateDrift(page.facts, now, Number.NEGATIVE_INFINITY);
    const gone = settleGone(database, {
      held: new Set(held.map(driftStateKey)),
      now: input.now,
      page,
    });
    syncInboxItems(database, { gone, now: input.now, raised });
    return page.next;
  });
