import type { DatabaseSync } from "node:sqlite";

import {
  type LiveTerminalControllerRequest,
  liveTerminalControllerRequestSchema,
} from "@maiaos/protocol";

import { makeNodeRuntimeError } from "../../runtime/errors.js";
import {
  transitionControllerLease,
  transitionControllerRequest,
} from "../live-lifecycle.js";

import { withImmediateTransaction } from "./live-command-shared.js";
import { LIVE_TERMINAL_EXECUTION_CAPABILITY } from "./live-record.js";
import { advanceLiveTerminalSqliteInteger } from "./sqlite-counter.js";

export type ControllerRequestRow = {
  readonly expiresAt: string;
  readonly id: string;
  readonly position: null | number;
  readonly reason: "expired" | "policy" | "queue_saturated" | null;
  readonly requestedAt: string;
  readonly requestedLeaseMs: number;
  readonly state: "denied" | "pending" | "ready";
  readonly terminalGeneration: number;
  readonly terminalId: string;
};

type PendingPositionRow = {
  readonly id: string;
  readonly position: number;
};

type ExpiredLeaseRow = { readonly id: string; readonly revision: string };
type ExpiredRequestRow = {
  readonly id: string;
  readonly state: "pending" | "ready";
};

type PendingPositionsInput = {
  readonly generation: number;
  readonly recordedAt: string;
  readonly terminalId: string;
};

export const controllerRequestFromRow = (
  row: ControllerRequestRow,
): LiveTerminalControllerRequest =>
  liveTerminalControllerRequestSchema.parse({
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

export const readControllerRequestRow = (
  database: DatabaseSync,
  where: string,
  values: readonly (number | string)[],
): ControllerRequestRow | undefined =>
  database
    .prepare(
      `SELECT controller_request_id AS id, terminal_id AS terminalId,
        generation AS terminalGeneration, state, position,
        denial_reason AS reason, requested_at AS requestedAt,
        requested_lease_ms AS requestedLeaseMs, expires_at AS expiresAt
       FROM terminal_live_controller_requests WHERE ${where}`,
    )
    .get(...values) as ControllerRequestRow | undefined;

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
      `SELECT controller_request_id AS id, position
       FROM terminal_live_controller_requests
       WHERE terminal_id = ? AND generation = ? AND state = 'pending'
       ORDER BY position ASC, requested_at ASC, controller_request_id ASC`,
    )
    .all(
      input.terminalId,
      input.generation,
    ) as unknown as readonly PendingPositionRow[];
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
    .all(
      input.terminalId,
      input.terminalGeneration,
      input.recordedAt,
    ) as unknown as readonly ExpiredLeaseRow[];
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
    .all(
      input.terminalId,
      input.terminalGeneration,
      input.recordedAt,
    ) as unknown as readonly ExpiredRequestRow[];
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

const readNextPendingControllerRequest = (
  database: DatabaseSync,
  input: ControllerPolicyInput,
): undefined | { readonly id: string } =>
  database
    .prepare(
      `SELECT controller_request_id AS id
       FROM terminal_live_controller_requests
       WHERE terminal_id = ? AND generation = ? AND state = 'pending'
       ORDER BY position ASC, requested_at ASC, controller_request_id ASC
       LIMIT 1`,
    )
    .get(input.terminalId, input.terminalGeneration) as
    undefined | { readonly id: string };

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
  withImmediateTransaction(database, () => {
    reconcileControllerPolicyInTransaction(database, input);
  });
};
