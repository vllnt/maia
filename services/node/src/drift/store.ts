import type { DatabaseSync } from "node:sqlite";

import { Schema } from "effect";

import { listAggregateEvents } from "../events/index.js";
import { PERSON_ACTOR_ID } from "../goal/index.js";
import {
  INBOX_PERSON_PRINCIPAL,
  postInboxItem,
  readNewestGoalDriftItem,
  settleGoalDriftItem,
} from "../inbox/index.js";
import {
  appendDerivedEvent,
  getAggregateRevision,
} from "../storage/journal/index.js";
import { inImmediateTransaction } from "../storage/transaction/index.js";

import {
  type DriftFactsPage,
  readDriftFacts,
  readWatchedHolders,
} from "./facts.js";
import {
  DRIFT_STALL_ITEM_QUIET_MILLISECONDS,
  type DriftFinding,
  driftStateKey,
  evaluateDrift,
} from "./rules.js";

/** The most watched goals one pass reads; the next page follows at once in its own transaction. */
export const MAX_DRIFT_GOALS_PER_SWEEP = 256;

/** Each Session's drift states keep their own journal stream, named by the Session. */
const SESSION_DRIFT_AGGREGATE = "session-drift";

const stateRowSchema = Schema.Struct({
  holderId: Schema.String,
  kind: Schema.Literals(["drift", "stall", "waiting"]),
  raisedAt: Schema.String,
  rule: Schema.Literals(["D1", "S1", "S2", "W1"]),
  sessionId: Schema.String,
});
const decodeStateRows = Schema.decodeUnknownSync(Schema.Array(stateRowSchema));
type StateRow = typeof stateRowSchema.Type;

const readOpenStates = (database: DatabaseSync): Map<string, StateRow> =>
  new Map(
    decodeStateRows(
      database
        .prepare(
          `SELECT session_id AS sessionId, kind, rule, holder_id AS holderId,
             raised_at AS raisedAt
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
};

type Pass = {
  /** The keys of the states that hold in this pass. */
  readonly held: ReadonlySet<string>;
  readonly now: string;
  readonly page: DriftFactsPage;
};

/**
 * Settles each open state that no longer holds under its goal, read in this
 * pass, or whose goal the Node stopped watching; returns them. A state raised
 * later than `now` stays open: the clock went back, and settling it would
 * raise the same quiet time a second time once the clock catches up.
 */
const settleGone = (
  database: DatabaseSync,
  { held, now, page }: Pass,
): readonly StateRow[] => {
  const read = new Set(page.facts.map(({ holderId }) => holderId));
  const watched = readWatchedHolders(database);
  const gone = [...readOpenStates(database).values()].filter(
    (state) =>
      !held.has(driftStateKey(state)) &&
      (!watched.has(state.holderId) ||
        (read.has(state.holderId) && state.raisedAt <= now)),
  );
  gone.forEach((state) => {
    settle(database, state, now);
  });
  return gone;
};

/** The states a person reads in the inbox: a prompt that waits has its own item already. */
const ITEM_KINDS: ReadonlySet<string> = new Set(["drift", "stall"]);

/** The newest drift events of one Session the quiet check reads; a state takes minutes to raise, so 30 minutes hold far fewer. */
const QUIET_LOOKBACK_EVENTS = 64;

const decodeEventKind = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Struct({ kind: Schema.String })),
);

/** The Session's stalls that settled after `since`, each with the time the Node raised it. */
const readSettledStalls = (
  database: DatabaseSync,
  sessionId: string,
  since: string,
): readonly { readonly raisedAt: string; readonly settledAt: string }[] => {
  const stream = {
    aggregateId: sessionId,
    aggregateType: SESSION_DRIFT_AGGREGATE,
  };
  const revision = Number(getAggregateRevision(database, stream) ?? 0);
  const stalls = listAggregateEvents(database, {
    ...stream,
    afterAggregateSequence: String(
      Math.max(0, revision - QUIET_LOOKBACK_EVENTS),
    ),
    limit: QUIET_LOOKBACK_EVENTS,
  }).filter(({ payloadJson }) => decodeEventKind(payloadJson).kind === "stall");
  return stalls.flatMap((event, index) => {
    const raised = stalls[index - 1];
    return event.eventType === "drift.settled" &&
      raised?.eventType === "drift.raised" &&
      event.recordedAt > since
      ? [{ raisedAt: raised.recordedAt, settledAt: event.recordedAt }]
      : [];
  });
};

/** A turn the person sent to the Session between two times. */
const PERSON_TURN = `SELECT 1 FROM session_turns t
  JOIN command_receipts c ON c.command_id = t.command_id
  WHERE t.session_id = ? AND c.actor_id = ?
    AND t.created_at >= ? AND t.created_at <= ? LIMIT 1`;

/**
 * Whether a person's own turn settled a stall on the Session within the last
 * 30 minutes (D-376): a person who replies at their own pace reads one item,
 * not one for each pause between replies.
 */
const personSettledStall = (
  database: DatabaseSync,
  sessionId: string,
  now: string,
): boolean => {
  const since = new Date(
    Date.parse(now) - DRIFT_STALL_ITEM_QUIET_MILLISECONDS,
  ).toISOString();
  return readSettledStalls(database, sessionId, since).some(
    ({ raisedAt, settledAt }) =>
      database
        .prepare(PERSON_TURN)
        .get(sessionId, PERSON_ACTOR_ID, raisedAt, settledAt) !== undefined,
  );
};

/**
 * Whether an open stall or drift is due its inbox item: the Session has no
 * item that still waits, none settled since the Node raised the state, and,
 * for a stall, no person's turn settled one in the last 30 minutes.
 */
const isItemDue = (
  database: DatabaseSync,
  state: StateRow,
  now: string,
): boolean => {
  const newest = readNewestGoalDriftItem(database, state.sessionId);
  const had =
    newest !== undefined &&
    (newest.state !== "settled" || newest.updatedAt >= state.raisedAt);
  if (had) return false;
  return (
    state.kind !== "stall" ||
    !personSettledStall(database, state.sessionId, now)
  );
};

const postGoalDriftItem = (
  database: DatabaseSync,
  sessionId: string,
  now: string,
): void => {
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
};

/**
 * One `goal_drift` item per Session while a stall or a drift holds on it. A
 * state of a goal read in this pass posts its item once due, at its raise or
 * once the 30 quiet minutes after a person's reply end, and the last state to
 * settle settles the item. The inbox holds one unsettled item per Session.
 */
const syncInboxItems = (
  database: DatabaseSync,
  { now, page }: Pass,
  gone: readonly StateRow[],
): void => {
  const read = new Set(page.facts.map(({ holderId }) => holderId));
  const open = [...readOpenStates(database).values()].filter(({ kind }) =>
    ITEM_KINDS.has(kind),
  );
  open
    .filter((state) => read.has(state.holderId))
    .filter((state) => isItemDue(database, state, now))
    .forEach(({ sessionId }) => {
      postGoalDriftItem(database, sessionId, now);
    });
  const held = new Set(open.map(({ sessionId }) => sessionId));
  gone
    .filter(
      ({ kind, sessionId }) => ITEM_KINDS.has(kind) && !held.has(sessionId),
    )
    .forEach(({ sessionId }) => {
      settleGoalDriftItem(database, sessionId, now);
    });
};

/**
 * One pass over a page of watched goals, in one transaction. It raises a
 * state that holds and has no row, settles a row whose state no longer
 * holds, and keeps the Session's `goal_drift` inbox item in step. Every time
 * it reads is a durable one, so a state stays open across a restart and a
 * threshold that passed while the Node was down holds at the first pass. A
 * pass that changes nothing writes nothing. Returns the next cursor.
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
    const open = readOpenStates(database);
    const found = evaluateDrift(page.facts, Date.parse(input.now));
    const raised = found.filter((finding) => !open.has(driftStateKey(finding)));
    raised.forEach((finding) => {
      raise(database, finding, input.now);
    });
    const pass = {
      held: new Set(found.map(driftStateKey)),
      now: input.now,
      page,
    };
    syncInboxItems(database, pass, settleGone(database, pass));
    return page.next;
  });
