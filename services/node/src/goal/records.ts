import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import type { SessionGoal } from "@maiaos/protocol";
import { Schema } from "effect";

import { makeNodeRuntimeError } from "../runtime/errors/index.js";

const rowSchema = Schema.Struct({
  digest: Schema.NullOr(Schema.String),
  revision: Schema.Number,
  sessionId: Schema.String,
  setAt: Schema.NullOr(Schema.String),
  text: Schema.NullOr(Schema.String),
});
const decodeRow = Schema.decodeUnknownSync(rowSchema, {
  onExcessProperty: "error",
});

const COLUMNS = `session_id AS sessionId, revision, text, digest, set_at AS setAt`;

/** A Session's goal record: its revision, and the goal when one is active. A cleared goal keeps its revision. */
export type GoalRecord = {
  readonly goal?: SessionGoal;
  readonly revision: string;
  readonly sessionId: string;
};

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
      digest: row.digest,
      revision,
      sessionId: row.sessionId,
      setAt: row.setAt,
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
