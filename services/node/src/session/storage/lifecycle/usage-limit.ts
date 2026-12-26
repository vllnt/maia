import { createHash } from "node:crypto";

import {
  type SessionUsageLimitSetParameters,
  sessionUsageLimitSetResultSchema,
} from "@maiaos/protocol";
import { Schema } from "effect";

import { commandReceiptFromPersisted } from "../../../command-receipt/storage/index.js";
import { PERSON_ACTOR_ID } from "../../../goal/index.js";
import { makeNodeRuntimeError } from "../../../runtime/errors/index.js";
import {
  advanceSignedSqliteInteger,
  appendFollowUpEventWithMutation,
  commitCommandWithMutation,
  findPersistedCommand,
} from "../../../storage/journal/index.js";
import { markSessionActivity } from "../../activity/index.js";
import {
  assertUsageLimitAction,
  usageLimitRetryAt,
} from "../../usage-limit/index.js";
import type { StoredSession } from "../projection/index.js";
import {
  readSession,
  refuseHeldSwitchFence,
  SESSION_AGGREGATE_TYPE,
  sessionRuntimeProfile,
} from "../record/index.js";

import type { LifecycleDatabase } from "./persisted.js";

const decodeUsageLimitReceipt = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Unknown),
);

const USAGE_LIMIT_METHOD = "session.usage-limit.set";

const usageLimitCommand = ({
  action,
  commandId,
  expectedRevision,
  sessionId,
}: SessionUsageLimitSetParameters) => ({
  actorId: PERSON_ACTOR_ID,
  commandId,
  method: USAGE_LIMIT_METHOD,
  requestDigest: createHash("sha256")
    .update(
      JSON.stringify([USAGE_LIMIT_METHOD, action, expectedRevision, sessionId]),
    )
    .digest("hex"),
});

const requirePendingUsageLimit = (
  current: StoredSession,
  { action, expectedRevision }: SessionUsageLimitSetParameters,
  now: string,
) => {
  if (current.revision !== expectedRevision)
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The Session changed. Read its current usage limit and try again.",
      true,
    );
  const limit = current.usageLimit;
  if (limit === undefined || current.archivedAt !== undefined)
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The Session has no pending usage limit.",
    );
  assertUsageLimitAction(limit, action, now);
  return limit;
};

const changeUsageLimit = (
  database: LifecycleDatabase,
  parameters: SessionUsageLimitSetParameters,
  now: string,
) => {
  const { action, sessionId } = parameters;
  const current = readSession(database, sessionId);
  const limit = requirePendingUsageLimit(current, parameters, now);
  const usageLimit = { ...limit, snoozed: action === "snooze" };
  const revision = advanceSignedSqliteInteger(current.revision);
  const session = { id: sessionId, revision: revision.toString(), usageLimit };
  const retryAt = usageLimitRetryAt(limit, action, now);
  const mutate = () => {
    refuseHeldSwitchFence(database, sessionId);
    database
      .prepare(
        "UPDATE session_usage_limits SET snoozed = ?, retry_at = ? WHERE session_id = ?",
      )
      .run(Number(usageLimit.snoozed), retryAt, sessionId);
    database
      .prepare(
        "UPDATE sessions SET revision = ?, updated_at = ? WHERE session_id = ?",
      )
      .run(revision, now, sessionId);
    markSessionActivity(database, sessionId, now);
  };
  return { current, mutate, session, usageLimit };
};

const recordUsageLimitChange = (
  database: LifecycleDatabase,
  parameters: SessionUsageLimitSetParameters,
  change: ReturnType<typeof changeUsageLimit> & { readonly now: string },
) => {
  const { expectedRevision, sessionId } = parameters;
  const { current, mutate, now, session, usageLimit } = change;
  return commitCommandWithMutation({
    database,
    input: {
      ...usageLimitCommand(parameters),
      aggregateId: sessionId,
      aggregateType: SESSION_AGGREGATE_TYPE,
      eventPayloadJson: JSON.stringify({
        ...sessionRuntimeProfile(current),
        usageLimit,
      }),
      eventType: "session.usage-limit.changed",
      expectedRevision: BigInt(expectedRevision),
      resultJson: JSON.stringify(session),
      targetId: sessionId,
      targetType: SESSION_AGGREGATE_TYPE,
    },
    mutate,
    recordedAt: now,
  });
};

const commitUsageLimitChange = (
  database: LifecycleDatabase,
  parameters: SessionUsageLimitSetParameters,
  now: string,
) => {
  const { commandId } = parameters;
  const change = changeUsageLimit(database, parameters, now);
  const { session } = change;
  const result = recordUsageLimitChange(database, parameters, {
    ...change,
    now,
  });
  return sessionUsageLimitSetResultSchema.parse({
    delivery: "new",
    method: USAGE_LIMIT_METHOD,
    receipt: commandReceiptFromPersisted(commandId, result),
    session,
  });
};

export const setSessionUsageLimit = (
  database: LifecycleDatabase,
  parameters: SessionUsageLimitSetParameters,
  now: string,
) => {
  const existing = findPersistedCommand(
    database,
    usageLimitCommand(parameters),
  );
  if (existing === undefined)
    return commitUsageLimitChange(database, parameters, now);
  return sessionUsageLimitSetResultSchema.parse({
    delivery: "duplicate",
    method: USAGE_LIMIT_METHOD,
    receipt: commandReceiptFromPersisted(parameters.commandId, existing),
    session: decodeUsageLimitReceipt(existing.resultJson),
  });
};

const expiredSnoozeRow = Schema.decodeUnknownSync(
  Schema.Struct({ commandId: Schema.String, sessionId: Schema.String }),
);

const clearUsageLimitSnooze = (
  database: LifecycleDatabase,
  current: StoredSession,
  now: string,
): void => {
  const revision = advanceSignedSqliteInteger(current.revision);
  database
    .prepare(
      "UPDATE session_usage_limits SET snoozed = 0, reset_at = NULL WHERE session_id = ?",
    )
    .run(current.id);
  database
    .prepare(
      "UPDATE sessions SET revision = ?, updated_at = ? WHERE session_id = ?",
    )
    .run(revision, now, current.id);
  markSessionActivity(database, current.id, now);
};

type ExpiredSnooze = {
  readonly commandId: string;
  readonly current: StoredSession;
  readonly usageLimit: NonNullable<StoredSession["usageLimit"]>;
};

const recordExpiredSnooze = (
  database: LifecycleDatabase,
  { commandId, current, usageLimit }: ExpiredSnooze,
  now: string,
): void => {
  appendFollowUpEventWithMutation({
    database,
    event: {
      aggregateId: current.id,
      aggregateType: SESSION_AGGREGATE_TYPE,
      commandId,
      eventPayloadJson: JSON.stringify({
        ...sessionRuntimeProfile(current),
        usageLimit,
      }),
      eventType: "session.usage-limit.changed",
      expectedRevision: BigInt(current.revision),
    },
    mutate: () => {
      clearUsageLimitSnooze(database, current, now);
    },
    recordedAt: now,
  });
};

const expireUsageLimitSnooze = (
  database: LifecycleDatabase,
  row: unknown,
  now: string,
): void => {
  const { commandId, sessionId } = expiredSnoozeRow(row);
  const current = readSession(database, sessionId);
  const limit = current.usageLimit;
  if (
    limit?.resetAt === undefined ||
    limit.resetAt > now ||
    (limit.replayable && !limit.snoozed)
  )
    return;
  const usageLimit = {
    replayable: limit.replayable,
    snoozed: false,
    turnId: limit.turnId,
  };
  recordExpiredSnooze(database, { commandId, current, usageLimit }, now);
};

/**
 * Publish the end of a snooze even when the failed turn needs manual review.
 * A Session under a switch fence waits for a later sweep, since the end moves
 * its revision; every Node write shares one semaphore, so the fence cannot
 * open between this read and the write.
 */
export const expireUsageLimitSnoozes = (
  database: LifecycleDatabase,
  now: string,
): void => {
  const due = database
    .prepare(
      `SELECT l.session_id AS sessionId, t.command_id AS commandId
       FROM session_usage_limits l JOIN session_turns t ON t.turn_id = l.turn_id
       JOIN sessions s ON s.session_id = l.session_id
       WHERE (l.snoozed = 1 OR l.replayable = 0) AND l.reset_at <= ?
         AND s.switch_fence IS NULL
       ORDER BY l.reset_at, l.session_id LIMIT 8`,
    )
    .all(now);
  due.forEach((row) => {
    expireUsageLimitSnooze(database, row, now);
  });
};
