import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import {
  GOAL_STATES,
  type GoalState,
  type SessionGoal,
} from "@maiaos/protocol";
import { Option, Schema } from "effect";

import { makeNodeRuntimeError } from "../runtime/errors/index.js";

const rowSchema = Schema.Struct({
  budgetLimit: Schema.NullOr(Schema.Number),
  budgetUnit: Schema.NullOr(Schema.Literal("turns")),
  budgetUsed: Schema.Number,
  digest: Schema.NullOr(Schema.String),
  dodJson: Schema.String,
  pausedBy: Schema.NullOr(Schema.String),
  revision: Schema.Number,
  sessionId: Schema.String,
  setAt: Schema.NullOr(Schema.String),
  state: Schema.Literals(GOAL_STATES),
  text: Schema.NullOr(Schema.String),
});
const decodeRow = Schema.decodeUnknownSync(rowSchema, {
  onExcessProperty: "error",
});
const decodeDod = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Array(
      Schema.Struct({
        done: Schema.NullOr(
          Schema.Struct({
            at: Schema.String,
            by: Schema.String,
            evidence: Schema.String,
          }),
        ),
        line: Schema.Number,
        text: Schema.String,
      }),
    ),
  ),
);

const COLUMNS = `session_id AS sessionId, revision, text, digest, set_at AS setAt,
  state, dod_json AS dodJson, budget_unit AS budgetUnit,
  budget_limit AS budgetLimit, budget_used AS budgetUsed, paused_by AS pausedBy`;

/** A Session's goal record: its revision, and the goal while it has one. A cleared goal keeps its revision. */
export type GoalRecord = {
  readonly goal?: SessionGoal;
  readonly revision: string;
  readonly sessionId: string;
};

/** The states a goal ends in; none of them changes again until a clear. */
export const ENDED_GOAL_STATES: ReadonlySet<GoalState> = new Set([
  "budget",
  "cancelled",
  "done",
  "failed",
]);

type GoalRow = typeof rowSchema.Type;

/** The budget a row holds, with what the Session spent; `null` when the goal set none. */
const budgetOf = (row: GoalRow): SessionGoal["budget"] =>
  row.budgetUnit === null || row.budgetLimit === null
    ? Option.getOrNull(Option.none())
    : { limit: row.budgetLimit, unit: row.budgetUnit, used: row.budgetUsed };

export const readGoalRecord = (
  database: DatabaseSync,
  sessionId: string,
): GoalRecord | undefined => {
  const stored = database
    .prepare(`SELECT ${COLUMNS} FROM session_goals WHERE session_id = ?`)
    .get(sessionId);
  if (stored === undefined) return undefined;
  const row = decodeRow(stored);
  const revision = String(row.revision);
  const record = { revision, sessionId: row.sessionId };
  if (row.text === null || row.digest === null || row.setAt === null)
    return record;
  return {
    ...record,
    goal: {
      budget: budgetOf(row),
      digest: row.digest,
      dod: decodeDod(row.dodJson),
      ...(row.pausedBy === null ? {} : { pausedBy: row.pausedBy }),
      revision,
      sessionId: row.sessionId,
      setAt: row.setAt,
      state: row.state,
      text: row.text,
    },
  };
};

export const requireSession = (
  database: DatabaseSync,
  sessionId: string,
): void => {
  const found = database
    .prepare("SELECT 1 AS found FROM sessions WHERE session_id = ?")
    .get(sessionId);
  if (found === undefined)
    throw makeNodeRuntimeError(
      "resource_not_found",
      "The Session was not found.",
    );
};

/**
 * Requires a Session whose executor can receive a goal. A Claude Code or Codex
 * Session has an executor binding. A Pi Session has none and never delivers a
 * goal, so this check fails for it.
 */
export const requireGoalSession = (
  database: DatabaseSync,
  sessionId: string,
): void => {
  requireSession(database, sessionId);
  const bound = database
    .prepare(
      "SELECT 1 AS bound FROM session_executor_bindings WHERE session_id = ?",
    )
    .get(sessionId);
  if (bound === undefined)
    throw makeNodeRuntimeError(
      "command_not_implemented",
      "Goals reach Claude Code and Codex Sessions only.",
    );
};

export const goalDigest = (text: string): string =>
  `sha256:${createHash("sha256").update(text, "utf8").digest("hex")}`;
