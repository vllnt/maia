import type { DatabaseSync } from "node:sqlite";

import { Schema } from "effect";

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

/** Settles each open state that no longer holds under its goal, read in this pass, or whose goal the Node stopped watching. */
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
): void => {
  const read = new Set(page.facts.map(({ holderId }) => holderId));
  const watched = readWatchedHolders(database);
  [...readOpenStates(database).entries()]
    .filter(
      ([key, state]) =>
        !held.has(key) &&
        (read.has(state.holderId) || !watched.has(state.holderId)),
    )
    .forEach(([, state]) => {
      settle(database, state, now);
    });
};

/**
 * One pass over a page of watched goals, in one transaction. It raises a
 * state that holds and has no row, and settles a row whose state no longer
 * holds. A state stays open across a restart: settling ignores the restart's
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
    evaluateDrift(page.facts, now, input.watchingSince)
      .filter((finding) => !open.has(driftStateKey(finding)))
      .forEach((finding) => {
        raise(database, finding, input.now);
      });
    const held = evaluateDrift(page.facts, now, Number.NEGATIVE_INFINITY);
    settleGone(database, {
      held: new Set(held.map(driftStateKey)),
      now: input.now,
      page,
    });
    return page.next;
  });
