import type { DatabaseSync } from "node:sqlite";

import type {
  LiveTerminalFailure,
  LiveTerminalSession,
} from "@maiaos/protocol";
import { Schema } from "effect";

import { makeNodeRuntimeError } from "../../../runtime/errors/index.js";
import { storedRowDecoder } from "../../../storage/row/index.js";
import { inImmediateTransaction } from "../../../storage/transaction/index.js";
import {
  advanceLiveTerminalSqliteInteger,
  LIVE_TERMINAL_EXECUTION_CAPABILITY,
  readLiveTerminalSession,
} from "../record/index.js";

import { lifecycleEvent } from "./controller/index.js";
import { transitionControllerLease } from "./lifecycle/index.js";

type LiveTerminalObservedExit =
  | { readonly code: null | number; readonly signal: null | string }
  | { readonly failed: true; readonly failure?: LiveTerminalFailure };

export type LiveTerminalProcessSettlement = {
  readonly cleanup: "known_identity_members_complete" | "unknown";
  readonly exit: LiveTerminalObservedExit;
  readonly generation: number;
  readonly recordedAt: string;
  readonly terminalId: string;
};

const exitSignalProjection = (
  signal?: string,
): "hangup" | "interrupt" | "kill" | "terminate" | "unknown" | undefined => {
  switch (signal) {
    case undefined:
      return;
    case "SIGHUP":
      return "hangup";
    case "SIGINT":
      return "interrupt";
    case "SIGKILL":
      return "kill";
    case "SIGTERM":
      return "terminate";
    default:
      return "unknown";
  }
};

export const liveTerminalExitProjection = (
  exit: LiveTerminalObservedExit,
  recordedAt: string,
): {
  readonly code?: number;
  readonly observedAt: string;
  readonly signal?: "hangup" | "interrupt" | "kill" | "terminate" | "unknown";
} => {
  if ("failed" in exit) return { observedAt: recordedAt, signal: "unknown" };
  const knownSignal = exitSignalProjection(exit.signal ?? undefined);
  return {
    ...(exit.code === null ? {} : { code: exit.code }),
    observedAt: recordedAt,
    ...(knownSignal === undefined ? {} : { signal: knownSignal }),
  };
};

type SettlementLease = { readonly id: string; readonly revision: bigint };

const revokeControllerLease = (
  database: DatabaseSync,
  input: LiveTerminalProcessSettlement,
  lease: SettlementLease,
): void => {
  transitionControllerLease("active", { type: "revoke" });
  database
    .prepare(
      `UPDATE terminal_live_controller_leases
       SET state = 'revoked', revision = ?, updated_at = ?
       WHERE lease_id = ? AND state = 'active'`,
    )
    .run(lease.revision, input.recordedAt, lease.id);
  insertLiveTerminalObserverEvent(database, {
    generation: input.generation,
    metadata: {
      capability: LIVE_TERMINAL_EXECUTION_CAPABILITY,
      leaseId: lease.id,
      reason: "policy",
    },
    recordedAt: input.recordedAt,
    terminalId: input.terminalId,
    type: "controller-revoked",
  });
};

export const insertLiveTerminalObserverEvent = (
  database: DatabaseSync,
  input: {
    readonly generation: number;
    readonly metadata: Readonly<Record<string, unknown>>;
    readonly recordedAt: string;
    readonly terminalId: string;
    readonly type: "cleanup" | "controller-revoked" | "exit";
  },
): void => {
  const session = readLiveTerminalSession(database, input.terminalId);
  const cursor = advanceLiveTerminalSqliteInteger(session.eventHead);
  database
    .prepare(
      `INSERT INTO terminal_live_events(
        terminal_id, event_cursor, generation, event_type, metadata_json,
        recorded_at
      ) VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .run(
      input.terminalId,
      cursor,
      input.generation,
      input.type,
      JSON.stringify(input.metadata),
      input.recordedAt,
    );
};

const revokeControllerAuthority = (
  database: DatabaseSync,
  input: LiveTerminalProcessSettlement,
  leases: readonly SettlementLease[],
): void => {
  leases.forEach((lease) => {
    revokeControllerLease(database, input, lease);
  });
  database
    .prepare(
      `UPDATE terminal_live_controller_requests
       SET state = 'denied', position = NULL, denial_reason = 'policy',
         updated_at = ?
       WHERE terminal_id = ? AND generation = ?
         AND state IN ('pending', 'ready')`,
    )
    .run(input.recordedAt, input.terminalId, input.generation);
};

const closeMutationInFlight = (
  database: DatabaseSync,
  terminalId: string,
): boolean =>
  database
    .prepare(
      `SELECT 1 FROM terminal_live_mutations
       WHERE terminal_id = ? AND method = 'terminal.session.close'
         AND dispatch_state IN ('prepared', 'dispatching', 'attempted')`,
    )
    .get(terminalId) !== undefined;

const settlementLeaseRowSchema = Schema.Struct({
  id: Schema.String,
  revision: Schema.String,
});
const decodeSettlementLeaseRow = storedRowDecoder(settlementLeaseRowSchema, {
  key: "lease_id",
  table: "terminal_live_controller_leases",
});

const readSettlementLeases = (
  database: DatabaseSync,
  input: LiveTerminalProcessSettlement,
): readonly SettlementLease[] =>
  database
    .prepare(
      `SELECT lease_id AS id, CAST(revision AS TEXT) AS revision
       FROM terminal_live_controller_leases
       WHERE terminal_id = ? AND generation = ? AND state = 'active'`,
    )
    .all(input.terminalId, input.generation)
    .map((row) => {
      const lease = decodeSettlementLeaseRow(row);
      return {
        id: lease.id,
        revision: advanceLiveTerminalSqliteInteger(lease.revision),
      };
    });

type PreparedSettlement = {
  readonly clean: boolean;
  readonly cleanupRevision: bigint;
  readonly leases: readonly SettlementLease[];
  readonly previous: LiveTerminalSession;
  readonly settledRevision: bigint;
};

const prepareProcessSettlement = (
  database: DatabaseSync,
  input: LiveTerminalProcessSettlement,
): LiveTerminalSession | PreparedSettlement => {
  const previous = readLiveTerminalSession(database, input.terminalId);
  if (
    previous.generation !== input.generation ||
    previous.state === "disconnected" ||
    previous.state === "exited" ||
    previous.state === "creating" ||
    closeMutationInFlight(database, input.terminalId)
  )
    return previous;
  if (previous.state !== "running")
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The live Terminal process settlement is stale.",
      true,
    );
  const leases = readSettlementLeases(database, input);
  const settledRevision = advanceLiveTerminalSqliteInteger(previous.revision);
  const clean = input.cleanup === "known_identity_members_complete";
  const cleanupRevision = clean
    ? advanceLiveTerminalSqliteInteger(previous.revision, 2)
    : settledRevision;
  advanceLiveTerminalSqliteInteger(previous.eventHead, leases.length + 3);
  return { clean, cleanupRevision, leases, previous, settledRevision };
};

const nullValue: null = JSON.parse("null");

/** The host's reason for an exit it failed, which an unknown cleanup alone keeps. */
const failureOf = (
  exit: LiveTerminalObservedExit,
  clean: boolean,
): null | string =>
  clean || !("failure" in exit) || exit.failure === undefined
    ? nullValue
    : JSON.stringify(exit.failure);

const updateSettledTerminal = (
  database: DatabaseSync,
  input: LiveTerminalProcessSettlement,
  prepared: PreparedSettlement,
): ReturnType<typeof liveTerminalExitProjection> => {
  const exit = liveTerminalExitProjection(input.exit, input.recordedAt);
  database
    .prepare(
      `UPDATE terminal_live_sessions
       SET state = ?, cleanup_state = ?, cleanup_reason = ?,
         cleanup_failure = ?, exit_code = ?, exit_signal = ?, exit_observed_at = ?,
         revision = ?, updated_at = ?
       WHERE terminal_id = ? AND generation = ? AND state = 'running'`,
    )
    .run(
      prepared.clean ? "exited" : "disconnected",
      prepared.clean ? "pending" : "unknown",
      prepared.clean ? nullValue : "host_failed",
      failureOf(input.exit, prepared.clean),
      exit.code ?? nullValue,
      exit.signal ?? nullValue,
      exit.observedAt,
      prepared.settledRevision,
      input.recordedAt,
      input.terminalId,
      input.generation,
    );
  return exit;
};

const emitTerminalExit = (
  database: DatabaseSync,
  input: LiveTerminalProcessSettlement,
  prepared: PreparedSettlement,
): void => {
  const exit = updateSettledTerminal(database, input, prepared);
  lifecycleEvent(database, prepared.previous, input.recordedAt);
  insertLiveTerminalObserverEvent(database, {
    generation: input.generation,
    metadata: { exit },
    recordedAt: input.recordedAt,
    terminalId: input.terminalId,
    type: "exit",
  });
};

const settleKnownCleanup = (
  database: DatabaseSync,
  input: LiveTerminalProcessSettlement,
  prepared: PreparedSettlement,
): void => {
  if (!prepared.clean) return;
  database
    .prepare(
      `UPDATE terminal_live_sessions
       SET cleanup_state = 'known_identity_members_complete',
         revision = ?, updated_at = ?
       WHERE terminal_id = ? AND generation = ? AND state = 'exited'`,
    )
    .run(
      prepared.cleanupRevision,
      input.recordedAt,
      input.terminalId,
      input.generation,
    );
};

const emitTerminalCleanup = (
  database: DatabaseSync,
  input: LiveTerminalProcessSettlement,
): void => {
  const current = readLiveTerminalSession(database, input.terminalId);
  insertLiveTerminalObserverEvent(database, {
    generation: input.generation,
    metadata: { cleanup: current.cleanup },
    recordedAt: input.recordedAt,
    terminalId: input.terminalId,
    type: "cleanup",
  });
};

const settleProcessInTransaction = (
  database: DatabaseSync,
  input: LiveTerminalProcessSettlement,
): LiveTerminalSession => {
  const prepared = prepareProcessSettlement(database, input);
  if ("id" in prepared) return prepared;
  revokeControllerAuthority(database, input, prepared.leases);
  emitTerminalExit(database, input, prepared);
  settleKnownCleanup(database, input, prepared);
  emitTerminalCleanup(database, input);
  return readLiveTerminalSession(database, input.terminalId);
};

export const recordLiveTerminalProcessSettlement = (
  database: DatabaseSync,
  input: LiveTerminalProcessSettlement,
): LiveTerminalSession =>
  inImmediateTransaction(database, () =>
    settleProcessInTransaction(database, input),
  );
