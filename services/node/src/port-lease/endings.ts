import type { DatabaseSync } from "node:sqlite";

import { PORT_LEASE_AGGREGATE_TYPE } from "@maiaos/protocol";

import { appendFollowUpEventWithMutation } from "../storage/journal/journal.js";

import {
  listExpiredPortLeases,
  listOrphanedPortLeases,
  listSessionPortLeases,
  readSessionState,
  type StoredPortLease,
  TERMINAL_SESSION_STATES,
} from "./records.js";

type EndReason = "owner_missing" | "session_ended" | "ttl_expired";

type Ending = { readonly reason: EndReason; readonly stored: StoredPortLease };

const endingEvent = (ending: Ending, state: "expired" | "released") => {
  const { commandId, lease } = ending.stored;
  return {
    aggregateId: lease.leaseId,
    aggregateType: PORT_LEASE_AGGREGATE_TYPE,
    commandId,
    eventPayloadJson: JSON.stringify({
      leaseId: lease.leaseId,
      ports: lease.ports,
      reason: ending.reason,
      state,
    }),
    eventType: `port.lease.${state}`,
    expectedRevision: BigInt(lease.revision),
  };
};

/**
 * Ends one active lease without a request: the Node journals the ending
 * against the command that granted it and frees its ports.
 */
const endLease = (database: DatabaseSync, ending: Ending, now: string) => {
  const state = ending.reason === "ttl_expired" ? "expired" : "released";
  appendFollowUpEventWithMutation({
    database,
    event: endingEvent(ending, state),
    mutate: () => {
      database
        .prepare(
          `UPDATE leases SET state = ?, end_reason = ?,
            revision = revision + 1, updated_at = max(?, updated_at)
           WHERE lease_id = ? AND state = 'active'`,
        )
        .run(state, ending.reason, now, ending.stored.lease.leaseId);
    },
    recordedAt: now,
  });
};

/** All endings commit together or not at all. */
const endAll = (
  database: DatabaseSync,
  endings: readonly Ending[],
  now: string,
): number => {
  if (endings.length === 0) return 0;
  database.exec("BEGIN IMMEDIATE");
  try {
    endings.forEach((ending) => {
      endLease(database, ending, now);
    });
    database.exec("COMMIT");
    return endings.length;
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
};

/** Expires every active lease whose time to live has passed at `now`. */
export const expirePortLeases = (database: DatabaseSync, now: string): number =>
  endAll(
    database,
    listExpiredPortLeases(database, now).map((stored) => ({
      reason: "ttl_expired",
      stored,
    })),
    now,
  );

/**
 * Releases a Session's active leases once its durable state is terminal. A
 * runtime that stops for a Node shutdown keeps them for its recovery.
 */
export const releaseEndedSessionPortLeases = (
  database: DatabaseSync,
  sessionId: string,
  now: string,
): number => {
  const state = readSessionState(database, sessionId);
  if (state !== undefined && !TERMINAL_SESSION_STATES.has(state)) return 0;
  return endAll(
    database,
    listSessionPortLeases(database, sessionId).map((stored) => ({
      reason: state === undefined ? "owner_missing" : "session_ended",
      stored,
    })),
    now,
  );
};

/**
 * Ends leases whose Session no longer exists or has ended, except for a
 * Session that still holds a runtime slot: its release follows its cleanup.
 */
export const releaseEndedSessionsPortLeases = (
  database: DatabaseSync,
  liveSessions: ReadonlySet<string>,
  now: string,
): number =>
  endAll(
    database,
    listOrphanedPortLeases(database).filter(
      ({ stored }) =>
        stored.lease.owner.kind !== "session" ||
        !liveSessions.has(stored.lease.owner.sessionId),
    ),
    now,
  );

/** At Node start: expiry first, then leases whose Session no longer exists or has ended. */
export const reconcilePortLeaseOwners = (
  database: DatabaseSync,
  now: string,
): number =>
  expirePortLeases(database, now) +
  releaseEndedSessionsPortLeases(database, new Set(), now);
