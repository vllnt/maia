import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import {
  GOAL_STATES,
  type GoalState,
  OPEN_GOAL_STATES,
  SESSION_LIST_GOAL_PREVIEW_LENGTH,
  type SessionGoal,
  type SessionListResult,
} from "@maiaos/protocol";
import { Option, Schema } from "effect";

import { applyBoardSignal } from "../board/delegate/index.js";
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
  version: Schema.Number,
});
export const decodeGoalRow = Schema.decodeUnknownSync(rowSchema, {
  onExcessProperty: "error",
});
export const decodeGoalDod = Schema.decodeUnknownSync(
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
        run: Schema.optional(Schema.String),
        text: Schema.String,
      }),
    ),
  ),
);

export const GOAL_COLUMNS = `session_id AS sessionId, revision, text, digest, set_at AS setAt,
  state, dod_json AS dodJson, budget_unit AS budgetUnit,
  budget_limit AS budgetLimit, budget_used AS budgetUsed, paused_by AS pausedBy, version`;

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
export const budgetOf = (row: GoalRow): SessionGoal["budget"] =>
  row.budgetUnit === null || row.budgetLimit === null
    ? Option.getOrNull(Option.none())
    : { limit: row.budgetLimit, unit: row.budgetUnit, used: row.budgetUsed };

/** A listed Session's open goal, as `session.list` carries it. */
export type ListedGoal = NonNullable<SessionListResult["goals"]>[number];

/**
 * The start of a goal's text on one line: whitespace runs become one space,
 * and a cut keeps whole characters within the preview length and ends in `…`.
 */
export const goalPreviewOf = (text: string): string => {
  const line = text.replaceAll(/\s+/gu, " ").trim();
  if (line.length <= SESSION_LIST_GOAL_PREVIEW_LENGTH) return line;
  const kept = Array.from(
    new Intl.Segmenter().segment(line),
    ({ segment }) => segment,
  ).reduce(
    (start, segment) =>
      start.length + segment.length < SESSION_LIST_GOAL_PREVIEW_LENGTH
        ? start + segment
        : start,
    "",
  );
  return `${kept.trimEnd()}…`;
};

const openGoalRow = Schema.Struct({
  sessionId: Schema.String,
  state: Schema.Literals(OPEN_GOAL_STATES),
  text: Schema.String,
});
const decodeOpenGoals = Schema.decodeUnknownSync(Schema.Array(openGoalRow));

const openGoalRows = (
  database: DatabaseSync,
  sessionIds: readonly string[],
) => {
  const states = OPEN_GOAL_STATES.map(() => "?").join(", ");
  const ids = sessionIds.map(() => "?").join(", ");
  return decodeOpenGoals(
    database
      .prepare(
        `SELECT session_id AS sessionId, state, text FROM session_goals
         WHERE text IS NOT NULL AND state IN (${states}) AND session_id IN (${ids})`,
      )
      .all(...OPEN_GOAL_STATES, ...sessionIds),
  );
};

/** The open goals of `sessionIds`, in their order: a Session with no goal, or one that ended, has none. */
export const readOpenGoals = (
  database: DatabaseSync,
  sessionIds: readonly string[],
): readonly ListedGoal[] => {
  if (sessionIds.length === 0) return [];
  const rows = openGoalRows(database, sessionIds);
  const byId = new Map(rows.map((row) => [row.sessionId, row]));
  return sessionIds.flatMap((sessionId) => {
    const row = byId.get(sessionId);
    const text = row === undefined ? "" : goalPreviewOf(row.text);
    return row === undefined || text === ""
      ? []
      : [{ sessionId, state: row.state, text }];
  });
};

export const readGoalRecord = (
  database: DatabaseSync,
  sessionId: string,
): GoalRecord | undefined => {
  const stored = database
    .prepare(`SELECT ${GOAL_COLUMNS} FROM session_goals WHERE session_id = ?`)
    .get(sessionId);
  if (stored === undefined) return undefined;
  const row = decodeGoalRow(stored);
  const revision = String(row.revision);
  const record = { revision, sessionId: row.sessionId };
  if (row.text === null || row.digest === null || row.setAt === null)
    return record;
  return {
    ...record,
    goal: {
      budget: budgetOf(row),
      digest: row.digest,
      dod: decodeGoalDod(row.dodJson),
      ...(row.pausedBy === null ? {} : { pausedBy: row.pausedBy }),
      revision,
      sessionId: row.sessionId,
      setAt: row.setAt,
      state: row.state,
      text: row.text,
      version: row.version,
    },
  };
};

/**
 * Tells the board that the Session's goal ended, in the caller's
 * transaction, once per goal revision: done completes a task the Session
 * holds by delegation and no open pull request holds in review; failed and
 * budget block it.
 */
export const signalBoardOfGoal = (
  database: DatabaseSync,
  sessionId: string,
  at: string,
): void => {
  const goal = readGoalRecord(database, sessionId)?.goal;
  if (goal === undefined) return;
  const key = `${sessionId}:${goal.revision}`;
  if (goal.state === "done") {
    const done = goal.dod.filter((line) => line.done !== null).length;
    applyBoardSignal(database, {
      at,
      sessionId,
      signal: {
        key,
        kind: "goal.done",
        result:
          goal.dod.length === 0
            ? "goal done"
            : `goal done: ${String(done)} of ${String(goal.dod.length)} lines`,
      },
    });
  }
  if (goal.state === "failed" || goal.state === "budget")
    applyBoardSignal(database, {
      at,
      sessionId,
      signal: { key, kind: "goal.blocked" },
    });
};

const versionRowSchema = Schema.Struct({
  digest: Schema.String,
  dod: Schema.fromJsonString(
    Schema.Array(
      Schema.Struct({
        run: Schema.optional(Schema.String),
        text: Schema.String,
      }),
    ),
  ),
  setAt: Schema.String,
  setBy: Schema.NullOr(Schema.String),
  text: Schema.String,
  version: Schema.Number,
});
const decodeVersionRow = Schema.decodeUnknownSync(versionRowSchema, {
  onExcessProperty: "error",
});

/** One version of a goal as `goal.show` lists it. */
export type GoalVersion = {
  readonly digest: string;
  readonly dod: readonly { readonly run?: string; readonly text: string }[];
  readonly setAt: string;
  readonly setBy?: string;
  readonly text: string;
  readonly version: number;
};

/** The newest `count` versions of a Session's goal, the newest first. */
export const readGoalHistory = (
  database: DatabaseSync,
  sessionId: string,
  count: number,
): readonly GoalVersion[] =>
  database
    .prepare(
      `SELECT version, text, digest, dod_json AS dod, set_at AS setAt, set_by AS setBy
       FROM session_goal_versions WHERE session_id = ?
       ORDER BY version DESC LIMIT ?`,
    )
    .all(sessionId, count)
    .map((stored) => {
      const { setBy, ...row } = decodeVersionRow(stored);
      return setBy === null ? row : { ...row, setBy };
    });

/** Keeps one version of a Session's goal: what a set or an update wrote, and who wrote it. */
export const insertGoalVersion = (
  database: DatabaseSync,
  values: GoalVersion & { readonly sessionId: string },
): void => {
  database
    .prepare(
      `INSERT INTO session_goal_versions(session_id, version, text, digest, dod_json, set_at, set_by)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      values.sessionId,
      values.version,
      values.text,
      values.digest,
      JSON.stringify(values.dod),
      values.setAt,
      Option.getOrNull(Option.fromUndefinedOr(values.setBy)),
    );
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
 * Requires a Session whose runtime can receive a goal: a bound vendor executor
 * Session (Claude Code, Codex, etc.) or a managed Pi Session.
 */
export const requireGoalSession = (
  database: DatabaseSync,
  sessionId: string,
): void => {
  requireSession(database, sessionId);
  const eligible = database
    .prepare(
      `SELECT 1 AS eligible FROM sessions
       WHERE session_id = ?
         AND ((runtime = 'pi' AND profile = 'pi-rpc')
           OR EXISTS (SELECT 1 FROM session_current_binding
             WHERE session_id = sessions.session_id))`,
    )
    .get(sessionId);
  if (eligible === undefined)
    throw makeNodeRuntimeError(
      "command_not_implemented",
      "Goals reach Claude Code, Codex and Pi Sessions only.",
    );
};

export const goalDigest = (text: string): string =>
  `sha256:${createHash("sha256").update(text, "utf8").digest("hex")}`;
