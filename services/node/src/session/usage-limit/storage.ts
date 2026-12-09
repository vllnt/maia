import type { DatabaseSync } from "node:sqlite";

import type { SessionUsageLimit } from "@maiaos/protocol";
import { Option, Schema } from "effect";

import { PERSON_ACTOR_ID, requirePersonWhilePaused } from "../../goal/index.js";
import { archivedProjectForSessionSql } from "../../hold/index.js";
import { nodeAutomationActorId } from "../../node-automation/index.js";
import {
  makeNodeRuntimeError,
  type ProviderUsageLimit,
} from "../../runtime/errors/index.js";
import { markSessionActivity } from "../activity/index.js";

const readSource = Schema.decodeUnknownSync(
  Schema.Struct({
    actorId: Schema.NullOr(Schema.String),
    attempts: Schema.Int,
    snoozed: Schema.Literals([0, 1]),
  }),
);

const readDue = Schema.decodeUnknownSync(
  Schema.Struct({
    inputText: Schema.String,
    revision: Schema.String,
    sessionId: Schema.String,
    turnId: Schema.String,
  }),
);

/** Delay the first probe and cap the interval at 15 minutes. */
export const usageLimitBackoff = (attempts: number): number =>
  Math.min(900, 30 * 2 ** Math.min(attempts, 5)) * 1000;

const addDelay = (now: string, delay: number): string =>
  new Date(Date.parse(now) + delay).toISOString();

export const usageLimitWakeAt = (
  limit: Pick<SessionUsageLimit, "resetAt">,
  now: string,
  attempts: number,
): string =>
  limit.resetAt !== undefined && limit.resetAt > now
    ? limit.resetAt
    : addDelay(now, usageLimitBackoff(attempts));

const readReplaySource = (database: DatabaseSync, turnId: string) =>
  readSource(
    database
      .prepare(
        `SELECT t.usage_limit_retry_count AS attempts,
        t.usage_limit_retry_snoozed AS snoozed,
        CASE WHEN r.method = 'turn.send' AND NOT EXISTS (
          SELECT 1 FROM run_ledger_dispatches d WHERE d.turn_id = t.turn_id
        ) THEN r.actor_id ELSE NULL END AS actorId
      FROM session_turns t LEFT JOIN command_receipts r USING (command_id)
      WHERE t.turn_id = ?`,
      )
      .get(turnId),
  );

const hasHostAuthority = (database: DatabaseSync, sessionId: string): boolean =>
  database
    .prepare(
      "SELECT 1 FROM sessions WHERE session_id = ? AND host_authority = 1",
    )
    .get(sessionId) !== undefined;

const replayActorAllowed = (
  source: ReturnType<typeof readReplaySource>,
  sessionId: string,
): boolean =>
  source.actorId === PERSON_ACTOR_ID ||
  (source.attempts > 0 &&
    source.actorId === nodeAutomationActorId("usage-limit", sessionId));

/** Automatic replay requires operator authority and a prompt that ran no tool. */
export const prepareUsageLimit = (
  database: DatabaseSync,
  turn: { readonly id: string; readonly sessionId: string },
  { limit, now }: { readonly limit: ProviderUsageLimit; readonly now: string },
) => {
  const source = readReplaySource(database, turn.id);
  const resetAt =
    limit.resetAt !== undefined && limit.resetAt > now
      ? limit.resetAt
      : undefined;
  const replayable =
    limit.replayable &&
    replayActorAllowed(source, turn.sessionId) &&
    !hasHostAuthority(database, turn.sessionId);
  const usageLimit = {
    replayable,
    ...(resetAt === undefined ? {} : { resetAt }),
    snoozed: source.snoozed === 1 && (replayable || resetAt !== undefined),
    turnId: turn.id,
  } satisfies SessionUsageLimit;
  return {
    retryAt: usageLimit.replayable
      ? usageLimitWakeAt(usageLimit, now, source.attempts)
      : Option.getOrNull(Option.none()),
    usageLimit,
  };
};

export const persistUsageLimit = (
  database: DatabaseSync,
  sessionId: string,
  { retryAt, usageLimit }: ReturnType<typeof prepareUsageLimit>,
): void => {
  database
    .prepare(
      `INSERT INTO session_usage_limits (session_id, turn_id, reset_at, retry_at, replayable, snoozed)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(session_id) DO UPDATE SET turn_id = excluded.turn_id,
       reset_at = excluded.reset_at, retry_at = excluded.retry_at,
       replayable = excluded.replayable, snoozed = excluded.snoozed`,
    )
    .run(
      sessionId,
      usageLimit.turnId,
      Option.getOrNull(Option.fromUndefinedOr(usageLimit.resetAt)),
      retryAt,
      Number(usageLimit.replayable),
      Number(usageLimit.snoozed),
    );
};

export const readDueUsageLimitTurns = (database: DatabaseSync, now: string) =>
  database
    .prepare(
      `SELECT l.turn_id AS turnId, l.session_id AS sessionId,
       t.input_text AS inputText, CAST(s.revision AS TEXT) AS revision
     FROM session_usage_limits l JOIN session_turns t ON t.turn_id = l.turn_id
       JOIN sessions s ON s.session_id = l.session_id
       JOIN workspaces w ON w.workspace_id = s.workspace_id
       JOIN projects p ON p.project_id = w.project_id
     WHERE l.retry_at <= ? AND s.archived_at IS NULL AND p.archived_at IS NULL
     ORDER BY l.retry_at, l.session_id LIMIT 8`,
    )
    .all(now)
    .map((row) => readDue(row));

const usageLimitChanged = () =>
  makeNodeRuntimeError(
    "storage_conflict",
    "The Session's usage limit recovery changed.",
    true,
  );

const decodeReset = Schema.decodeUnknownSync(Schema.NullOr(Schema.String));

/** A retry must match the current due refusal and respect the Session hold. */
export const dueUsageLimitReset = (
  database: DatabaseSync,
  {
    sessionId,
    turnId,
  }: { readonly sessionId: string; readonly turnId: string },
  now: string,
): string | undefined => {
  const row = database
    .prepare(
      `SELECT reset_at AS resetAt FROM session_usage_limits
      WHERE session_id = ? AND turn_id = ? AND retry_at <= ?`,
    )
    .get(sessionId, turnId, now);
  if (row === undefined) throw usageLimitChanged();
  requirePersonWhilePaused(database, {
    actorId: nodeAutomationActorId("usage-limit", sessionId),
    sessionId,
  });
  return decodeReset(row.resetAt) ?? undefined;
};

/** This fence and the ordinary turn insert share one write transaction. */
export const consumeUsageLimit = (
  database: DatabaseSync,
  input: {
    readonly now: string;
    readonly sessionId: string;
    readonly sourceTurnId: string;
    readonly turnId: string;
  },
): void => {
  const result = database
    .prepare(
      `UPDATE session_turns SET usage_limit_retry_count = (
       SELECT usage_limit_retry_count + 1 FROM session_turns WHERE turn_id = ?1
     ), usage_limit_retry_snoozed = (
       SELECT CASE WHEN reset_at IS NULL THEN snoozed ELSE 0 END
       FROM session_usage_limits WHERE session_id = ?2
     ) WHERE turn_id = ?3 AND EXISTS (
       SELECT 1 FROM session_usage_limits WHERE session_id = ?2
       AND turn_id = ?1 AND retry_at <= ?4
     )`,
    )
    .run(input.sourceTurnId, input.sessionId, input.turnId, input.now);
  if (Number(result.changes) !== 1) throw usageLimitChanged();
  database
    .prepare("DELETE FROM session_usage_limits WHERE session_id = ?")
    .run(input.sessionId);
  markSessionActivity(database, input.sessionId, input.now);
};

export const deferUsageLimit = (
  database: DatabaseSync,
  input: {
    readonly retry: boolean;
    readonly sessionId: string;
    readonly turnId: string;
  },
  now: string,
): void => {
  database
    .prepare(
      `UPDATE session_usage_limits SET retry_at = CASE
       WHEN ?1 = 0 THEN NULL ELSE MAX(COALESCE(reset_at, ?2), ?2) END
     WHERE session_id = ?3 AND turn_id = ?4 AND retry_at <= ?5
       AND NOT ${archivedProjectForSessionSql("?3")}`,
    )
    .run(
      Number(input.retry),
      addDelay(now, 30_000),
      input.sessionId,
      input.turnId,
      now,
    );
};
