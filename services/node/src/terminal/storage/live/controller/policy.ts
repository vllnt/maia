import type { DatabaseSync } from "node:sqlite";

import {
  type LiveTerminalControllerRequest,
  liveTerminalControllerRequestSchema,
} from "@maiaos/protocol";
import { Option, Schema } from "effect";

import { makeNodeRuntimeError } from "../../../../runtime/errors/index.js";
import { inImmediateTransaction } from "../../../../storage/transaction/index.js";
import {
  advanceLiveTerminalSqliteInteger,
  LIVE_TERMINAL_EXECUTION_CAPABILITY,
} from "../../record/index.js";
import {
  transitionControllerLease,
  transitionControllerRequest,
} from "../lifecycle/index.js";

/** Read SQLite integers as TEXT: an out-of-range value then fails to decode instead of throwing in the driver. */
const safeInteger = Schema.NumberFromString.check(Schema.isInt());
const positiveInteger = safeInteger.check(Schema.isGreaterThanOrEqualTo(1));

const controllerRequestRowSchema = Schema.Struct({
  expiresAt: Schema.String,
  id: Schema.String,
  position: Schema.NullOr(positiveInteger),
  reason: Schema.NullOr(
    Schema.Literals(["expired", "policy", "queue_saturated"]),
  ),
  requestedAt: Schema.String,
  requestedLeaseMs: positiveInteger,
  state: Schema.Literals(["denied", "pending", "ready"]),
  terminalGeneration: positiveInteger,
  terminalId: Schema.String,
});
export type ControllerRequestRow = typeof controllerRequestRowSchema.Type;

const pendingPositionRowSchema = Schema.Struct({
  id: Schema.String,
  position: positiveInteger,
});
const expiredLeaseRowSchema = Schema.Struct({
  id: Schema.String,
  revision: Schema.String.check(Schema.isPattern(/^[1-9][0-9]*$/u)),
});
const expiredRequestRowSchema = Schema.Struct({
  id: Schema.String,
  state: Schema.Literals(["pending", "ready"]),
});

const corruptRow = (what: string) =>
  makeNodeRuntimeError("storage_corrupt", `A ${what} row is malformed.`);

/** Decodes one SQLite row; a row of the wrong shape is corrupt storage, never a value to use. */
const decodeRow = <TSchema extends Schema.Decoder<unknown>>(
  schema: TSchema,
  what: string,
) => {
  const decode = Schema.decodeUnknownOption(schema);
  return (row: unknown): TSchema["Type"] =>
    Option.match(decode(row), {
      onNone: () => {
        throw corruptRow(what);
      },
      onSome: (decoded) => decoded,
    });
};

const decodeControllerRequestShape = decodeRow(
  controllerRequestRowSchema,
  "controller request",
);
const decodePendingPositionRow = decodeRow(
  pendingPositionRowSchema,
  "pending controller position",
);
const decodeExpiredLeaseRow = decodeRow(
  expiredLeaseRowSchema,
  "controller lease",
);
const decodeExpiredRequestRow = decodeRow(
  expiredRequestRowSchema,
  "controller request",
);

type PendingPositionsInput = {
  readonly generation: number;
  readonly recordedAt: string;
  readonly terminalId: string;
};

/** The protocol request this row stands for; the protocol schema owns timestamps, bounds and the state, reason and position pairing. */
const controllerRequestCandidate = (row: ControllerRequestRow) => ({
  capability: LIVE_TERMINAL_EXECUTION_CAPABILITY,
  expiresAt: row.expiresAt,
  id: row.id,
  ...(row.state === "pending" && row.position !== null
    ? { position: row.position }
    : {}),
  ...(row.state === "denied" && row.reason !== null
    ? { reason: row.reason }
    : {}),
  requestedAt: row.requestedAt,
  state: row.state,
  terminalGeneration: row.terminalGeneration,
  terminalId: row.terminalId,
});

const decodeControllerRequestRow = (row: unknown): ControllerRequestRow => {
  const decoded = decodeControllerRequestShape(row);
  if (
    !liveTerminalControllerRequestSchema.safeParse(
      controllerRequestCandidate(decoded),
    ).success
  )
    throw corruptRow("controller request");
  return decoded;
};

export const controllerRequestFromRow = (
  row: ControllerRequestRow,
): LiveTerminalControllerRequest =>
  liveTerminalControllerRequestSchema.parse(controllerRequestCandidate(row));

export const readControllerRequestRow = (
  database: DatabaseSync,
  where: string,
  values: readonly (number | string)[],
): ControllerRequestRow | undefined => {
  const row = database
    .prepare(
      `SELECT controller_request_id AS id, terminal_id AS terminalId,
        CAST(generation AS TEXT) AS terminalGeneration, state,
        CAST(position AS TEXT) AS position,
        denial_reason AS reason, requested_at AS requestedAt,
        CAST(requested_lease_ms AS TEXT) AS requestedLeaseMs,
        expires_at AS expiresAt
       FROM terminal_live_controller_requests WHERE ${where}`,
    )
    .get(...values);
  return row === undefined ? undefined : decodeControllerRequestRow(row);
};

export const readControllerRequestRowByIdentity = (
  database: DatabaseSync,
  input: {
    readonly controllerRequestId: string;
    readonly terminalGeneration: number;
    readonly terminalId: string;
  },
): ControllerRequestRow => {
  const row = readControllerRequestRow(
    database,
    "controller_request_id = ? AND terminal_id = ? AND generation = ?",
    [input.controllerRequestId, input.terminalId, input.terminalGeneration],
  );
  if (row === undefined) {
    throw makeNodeRuntimeError(
      "resource_not_found",
      "The controller request was not found.",
    );
  }
  return row;
};

export const readControllerRequest = (
  database: DatabaseSync,
  input: {
    readonly controllerRequestId: string;
    readonly terminalGeneration: number;
    readonly terminalId: string;
  },
): LiveTerminalControllerRequest =>
  controllerRequestFromRow(readControllerRequestRowByIdentity(database, input));

export const normalizePendingPositions = (
  database: DatabaseSync,
  input: PendingPositionsInput,
): void => {
  const rows = database
    .prepare(
      `SELECT controller_request_id AS id, CAST(position AS TEXT) AS position
       FROM terminal_live_controller_requests
       WHERE terminal_id = ? AND generation = ? AND state = 'pending'
       ORDER BY terminal_live_controller_requests.position ASC,
         requested_at ASC, controller_request_id ASC`,
    )
    .all(input.terminalId, input.generation)
    .map(decodePendingPositionRow);
  rows.forEach((row, index) => {
    const position = index + 1;
    if (row.position === position) return;
    database
      .prepare(
        `UPDATE terminal_live_controller_requests
         SET position = ?, updated_at = ?
         WHERE controller_request_id = ? AND state = 'pending'`,
      )
      .run(position, input.recordedAt, row.id);
  });
};

type ControllerPolicyInput = {
  readonly recordedAt: string;
  readonly terminalGeneration: number;
  readonly terminalId: string;
};

const expireControllerLeases = (
  database: DatabaseSync,
  input: ControllerPolicyInput,
): void => {
  const rows = database
    .prepare(
      `SELECT lease_id AS id, CAST(revision AS TEXT) AS revision
       FROM terminal_live_controller_leases
       WHERE terminal_id = ? AND generation = ? AND state = 'active'
         AND expires_at <= ?`,
    )
    .all(input.terminalId, input.terminalGeneration, input.recordedAt)
    .map(decodeExpiredLeaseRow);
  rows.forEach(({ id, revision }) => {
    transitionControllerLease("active", { type: "expire" });
    const nextRevision = advanceLiveTerminalSqliteInteger(revision);
    database
      .prepare(
        `UPDATE terminal_live_controller_leases
         SET state = 'expired', revision = ?, updated_at = ?
         WHERE lease_id = ? AND state = 'active'`,
      )
      .run(nextRevision, input.recordedAt, id);
  });
};

const expireControllerRequests = (
  database: DatabaseSync,
  input: ControllerPolicyInput,
): void => {
  const rows = database
    .prepare(
      `SELECT controller_request_id AS id, state
       FROM terminal_live_controller_requests
       WHERE terminal_id = ? AND generation = ?
         AND state IN ('pending', 'ready') AND expires_at <= ?`,
    )
    .all(input.terminalId, input.terminalGeneration, input.recordedAt)
    .map(decodeExpiredRequestRow);
  rows.forEach(({ id, state }) => {
    transitionControllerRequest(state, { type: "deny" });
    database
      .prepare(
        `UPDATE terminal_live_controller_requests
         SET state = 'denied', position = NULL, denial_reason = 'expired',
           updated_at = ?
         WHERE controller_request_id = ? AND state = ?`,
      )
      .run(input.recordedAt, id, state);
  });
};

const controllerAuthorityOccupied = (
  database: DatabaseSync,
  input: ControllerPolicyInput,
): boolean => {
  const activeLease = database
    .prepare(
      `SELECT 1 FROM terminal_live_controller_leases
       WHERE terminal_id = ? AND generation = ? AND state = 'active'`,
    )
    .get(input.terminalId, input.terminalGeneration);
  const readyRequest = database
    .prepare(
      `SELECT 1 FROM terminal_live_controller_requests
       WHERE terminal_id = ? AND generation = ? AND state = 'ready'`,
    )
    .get(input.terminalId, input.terminalGeneration);
  return activeLease !== undefined || readyRequest !== undefined;
};

/** The next pending request, decoded in full so promotion never touches a corrupt row. */
const readNextPendingControllerRequest = (
  database: DatabaseSync,
  input: ControllerPolicyInput,
): ControllerRequestRow | undefined =>
  readControllerRequestRow(
    database,
    `terminal_id = ? AND generation = ? AND state = 'pending'
     ORDER BY terminal_live_controller_requests.position ASC,
       requested_at ASC, controller_request_id ASC
     LIMIT 1`,
    [input.terminalId, input.terminalGeneration],
  );

const promoteNextControllerRequest = (
  database: DatabaseSync,
  input: ControllerPolicyInput,
): void => {
  if (controllerAuthorityOccupied(database, input)) return;
  const pending = readNextPendingControllerRequest(database, input);
  if (pending === undefined) return;
  transitionControllerRequest("pending", { type: "ready" });
  database
    .prepare(
      `UPDATE terminal_live_controller_requests
       SET state = 'ready', position = NULL, updated_at = ?
       WHERE controller_request_id = ? AND state = 'pending'`,
    )
    .run(input.recordedAt, pending.id);
};

export const reconcileControllerPolicyInTransaction = (
  database: DatabaseSync,
  input: ControllerPolicyInput,
): void => {
  expireControllerLeases(database, input);
  expireControllerRequests(database, input);
  promoteNextControllerRequest(database, input);
  normalizePendingPositions(database, {
    generation: input.terminalGeneration,
    recordedAt: input.recordedAt,
    terminalId: input.terminalId,
  });
};

export const reconcileLiveTerminalControllerPolicy = (
  database: DatabaseSync,
  input: {
    readonly recordedAt: string;
    readonly terminalGeneration: number;
    readonly terminalId: string;
  },
): void => {
  inImmediateTransaction(database, () => {
    reconcileControllerPolicyInTransaction(database, input);
  });
};
