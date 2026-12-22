import type { DatabaseSync } from "node:sqlite";

import {
  PORT_LEASE_SCHEMA_VERSION,
  type PortLease,
  type PortLeaseListParameters,
  portLeaseSchema,
} from "@maiaos/protocol";
import { Schema } from "effect";

import { makeNodeRuntimeError } from "../../runtime/errors/index.js";

/** Port leases are the `port` kind of the generic `leases` table. */
export const PORT_LEASE_KIND = "port";

/** A Session in these states has ended; resume may start it again later. */
export const TERMINAL_SESSION_STATES: ReadonlySet<string> = new Set([
  "failed",
  "stopped",
]);

const leaseRowSchema = Schema.Struct({
  commandId: Schema.String,
  endReason: Schema.NullOr(
    Schema.Literals([
      "owner_missing",
      "owner_released",
      "session_ended",
      "ttl_expired",
    ]),
  ),
  expiresAt: Schema.String,
  grantedAt: Schema.String,
  keys: Schema.String,
  leaseId: Schema.String,
  ownerId: Schema.String,
  ownerKind: Schema.Literals(["principal", "session"]),
  purpose: Schema.String,
  revision: Schema.Number,
  sequence: Schema.Number,
  state: Schema.Literals(["active", "expired", "released"]),
  updatedAt: Schema.String,
});
const decodeRow = Schema.decodeUnknownSync(leaseRowSchema, {
  onExcessProperty: "error",
});

/** A durable lease with the private identity automatic endings journal against. */
export type StoredPortLease = {
  readonly commandId: string;
  readonly lease: PortLease;
  readonly sequence: number;
};

/** The first key's row speaks for its lease; the keys come back in grant order. */
const leaseColumns = `
  leases.sequence,
  leases.lease_id AS leaseId,
  leases.command_id AS commandId,
  leases.owner_kind AS ownerKind,
  leases.owner_id AS ownerId,
  leases.purpose,
  leases.state,
  leases.end_reason AS endReason,
  leases.revision,
  leases.granted_at AS grantedAt,
  leases.expires_at AS expiresAt,
  leases.updated_at AS updatedAt,
  (SELECT group_concat(keyed.key, ',' ORDER BY keyed.position)
    FROM leases AS keyed WHERE keyed.lease_id = leases.lease_id) AS keys`;
const portLeaseRows = `FROM leases WHERE leases.kind = '${PORT_LEASE_KIND}' AND leases.position = 0`;

const project = (row: typeof leaseRowSchema.Type): StoredPortLease => ({
  commandId: row.commandId,
  lease: portLeaseSchema.parse({
    ...(row.endReason === null ? {} : { endReason: row.endReason }),
    expiresAt: row.expiresAt,
    grantedAt: row.grantedAt,
    leaseId: row.leaseId,
    owner:
      row.ownerKind === "session"
        ? { kind: "session", sessionId: row.ownerId }
        : { kind: "principal", principalId: row.ownerId },
    ports: row.keys.split(",").map(Number),
    purpose: row.purpose,
    revision: String(row.revision),
    schemaVersion: PORT_LEASE_SCHEMA_VERSION,
    state: row.state,
    updatedAt: row.updatedAt,
  }),
  sequence: row.sequence,
});

const decodeStored = (value: unknown): StoredPortLease => {
  try {
    return project(decodeRow(value));
  } catch {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "A stored port lease is invalid.",
    );
  }
};

export const readStoredPortLease = (
  database: DatabaseSync,
  leaseId: string,
): StoredPortLease | undefined => {
  const row = database
    .prepare(`SELECT ${leaseColumns} ${portLeaseRows} AND leases.lease_id = ?`)
    .get(leaseId);
  return row === undefined ? undefined : decodeStored(row);
};

export const requireStoredPortLease = (
  database: DatabaseSync,
  leaseId: string,
): StoredPortLease => {
  const stored = readStoredPortLease(database, leaseId);
  if (stored === undefined)
    throw makeNodeRuntimeError(
      "port_lease_not_found",
      "The port lease does not exist.",
    );
  return stored;
};

/** Active leases past their expiry at `now`, oldest first. */
export const listExpiredPortLeases = (
  database: DatabaseSync,
  now: string,
): readonly StoredPortLease[] =>
  database
    .prepare(
      `SELECT ${leaseColumns} ${portLeaseRows}
       AND leases.state = 'active' AND leases.expires_at <= ?
       ORDER BY leases.sequence`,
    )
    .all(now)
    .map(decodeStored);

/** Active leases a Session owns, oldest first. */
export const listSessionPortLeases = (
  database: DatabaseSync,
  sessionId: string,
): readonly StoredPortLease[] =>
  database
    .prepare(
      `SELECT ${leaseColumns} ${portLeaseRows}
       AND leases.state = 'active' AND leases.owner_kind = 'session'
       AND leases.owner_id = ? ORDER BY leases.sequence`,
    )
    .all(sessionId)
    .map(decodeStored);

export type OrphanedPortLease = {
  readonly reason: "owner_missing" | "session_ended";
  readonly stored: StoredPortLease;
};

const orphaned = ({
  sessionState,
  ...row
}: Record<string, unknown>): readonly OrphanedPortLease[] => {
  if (sessionState === null)
    return [{ reason: "owner_missing", stored: decodeStored(row) }];
  return TERMINAL_SESSION_STATES.has(String(sessionState))
    ? [{ reason: "session_ended", stored: decodeStored(row) }]
    : [];
};

/**
 * Active Session leases whose Session no longer exists or has ended, with
 * the reason a Node start records for each.
 */
export const listOrphanedPortLeases = (
  database: DatabaseSync,
): readonly OrphanedPortLease[] =>
  database
    .prepare(
      `SELECT ${leaseColumns},
         (SELECT state FROM sessions WHERE session_id = leases.owner_id) AS sessionState
       ${portLeaseRows} AND leases.state = 'active'
       AND leases.owner_kind = 'session' ORDER BY leases.sequence`,
    )
    .all()
    .flatMap(orphaned);

export const heldPorts = (database: DatabaseSync): ReadonlySet<number> =>
  new Set(
    database
      .prepare(
        `SELECT key FROM leases WHERE kind = '${PORT_LEASE_KIND}' AND state = 'active'`,
      )
      .all()
      .map((row) => Number(row.key)),
  );

/** A cursor filtered by Session must be that Session's lease, so a page names no other. */
const afterSequence = (
  database: DatabaseSync,
  input: Pick<PortLeaseListParameters, "afterCursor" | "sessionId">,
): number => {
  if (input.afterCursor === undefined) return 0;
  const stored = requireStoredPortLease(database, input.afterCursor);
  if (
    input.sessionId === undefined ||
    (stored.lease.owner.kind === "session" &&
      stored.lease.owner.sessionId === input.sessionId)
  )
    return stored.sequence;
  throw makeNodeRuntimeError(
    "port_lease_not_found",
    "The port lease does not exist.",
  );
};

/** One page of active leases; the cursor is the last lease id of the page. */
export const listActivePortLeases = (
  database: DatabaseSync,
  input: PortLeaseListParameters,
): { readonly items: readonly PortLease[]; readonly nextCursor?: string } => {
  const nothing: null = JSON.parse("null");
  const rows = database
    .prepare(
      `SELECT ${leaseColumns} ${portLeaseRows}
       AND leases.state = 'active' AND leases.sequence > ?
       AND (? IS NULL OR (leases.owner_kind = 'session' AND leases.owner_id = ?))
       ORDER BY leases.sequence LIMIT ?`,
    )
    .all(
      afterSequence(database, input),
      input.sessionId ?? nothing,
      input.sessionId ?? nothing,
      input.limit + 1,
    )
    .map((row) => decodeStored(row).lease);
  const items = rows.slice(0, input.limit);
  const last = items.at(-1);
  return rows.length > input.limit && last !== undefined
    ? { items, nextCursor: last.leaseId }
    : { items };
};

/** The Session's state, or undefined when no such Session exists. */
export const readSessionState = (
  database: DatabaseSync,
  sessionId: string,
): string | undefined => {
  const row = database
    .prepare("SELECT state FROM sessions WHERE session_id = ?")
    .get(sessionId);
  return row === undefined ? undefined : String(row.state);
};
