import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import {
  type LiveTerminalMutationOutcomeUnknown,
  liveTerminalMutationOutcomeUnknownSchema,
  type LiveTerminalObserverEvent,
  liveTerminalObserverEventSchema,
  type LiveTerminalSession,
  liveTerminalSessionSchema,
} from "@maiaos/protocol";
import { Schema } from "effect";

import { appendEvent } from "../../../events/index.js";
import { makeNodeRuntimeError } from "../../../runtime/errors/index.js";
import {
  advanceLiveTerminalSqliteInteger,
  LIVE_TERMINAL_EXECUTION_CAPABILITY,
  readLiveTerminalSession,
} from "../record/index.js";

import {
  transitionControllerLease,
  transitionControllerRequest,
  transitionLiveTerminalRecovery,
} from "./lifecycle/index.js";
import { liveTerminalRetentionInternals } from "./lifecycle/index.js";
import { validateLiveTerminalRecordedAt } from "./mutations/index.js";

const unfinishedMutationRowSchema = Schema.Struct({
  commandId: Schema.String,
  dispatchState: Schema.Literals(["attempted", "dispatching"]),
  effectPhase: Schema.Literals([
    "native-effect",
    "source-cleanup",
    "target-start",
  ]),
  generation: Schema.Number,
  inputByteLength: Schema.NullOr(Schema.Number),
  inputDigest: Schema.NullOr(Schema.String),
  inputId: Schema.NullOr(Schema.String),
  inputSequence: Schema.NullOr(Schema.Number),
  method: Schema.Literals([
    "terminal.create",
    "terminal.input.write",
    "terminal.session.close",
    "terminal.session.resize",
    "terminal.session.restart",
    "terminal.session.signal",
  ]),
  mutationSequence: Schema.Number,
  nativeOperationSequence: Schema.NullOr(Schema.Number),
  plannedTargetGeneration: Schema.NullOr(Schema.Number),
  requestDigest: Schema.String,
  targetAttempt: Schema.NullOr(
    Schema.Literals(["attempted", "may-have-been-attempted", "not-attempted"]),
  ),
  terminalId: Schema.String,
});

type UnfinishedMutationRow = typeof unfinishedMutationRowSchema.Type;
const decodeUnfinishedMutationRow = Schema.decodeUnknownSync(
  unfinishedMutationRowSchema,
);

const controllerRequestRowSchema = Schema.Struct({
  state: Schema.Literals(["pending", "ready"]),
});
const decodeControllerRequestRow = Schema.decodeUnknownSync(
  controllerRequestRowSchema,
);
const controllerLeaseRowSchema = Schema.Struct({
  leaseId: Schema.String,
  revision: Schema.String,
});
const decodeControllerLeaseRow = Schema.decodeUnknownSync(
  controllerLeaseRowSchema,
);
const terminalIdRowSchema = Schema.Struct({ terminalId: Schema.String });
const decodeTerminalIdRow = Schema.decodeUnknownSync(terminalIdRowSchema);

const readUnfinishedMutations = (
  database: DatabaseSync,
): readonly UnfinishedMutationRow[] =>
  database
    .prepare(
      `SELECT command_id AS commandId, terminal_id AS terminalId, generation,
        planned_target_generation AS plannedTargetGeneration,
        mutation_sequence AS mutationSequence,
        native_operation_sequence AS nativeOperationSequence, method,
        request_digest AS requestDigest, input_id AS inputId,
        input_sequence AS inputSequence,
        input_byte_length AS inputByteLength, input_digest AS inputDigest,
        effect_phase AS effectPhase, dispatch_state AS dispatchState,
        target_attempt AS targetAttempt
       FROM terminal_live_mutations
       WHERE dispatch_state IN ('dispatching', 'attempted')
       ORDER BY terminal_id, generation, mutation_sequence`,
    )
    .all()
    .map((row) => decodeUnfinishedMutationRow(row));

const operationForMethod = (
  method: UnfinishedMutationRow["method"],
): Exclude<LiveTerminalMutationOutcomeUnknown["operation"], "delete"> => {
  switch (method) {
    case "terminal.create":
      return "create";
    case "terminal.input.write":
      return "write";
    case "terminal.session.close":
      return "close";
    case "terminal.session.resize":
      return "resize";
    case "terminal.session.restart":
      return "restart";
    case "terminal.session.signal":
      return "signal";
  }
};

const unknownCleanup = (
  reason: "native_acknowledgement_lost" | "node_restarted",
) => ({
  reason,
  semantic: "known_identity_members" as const,
  state: "unknown" as const,
});

const nextCursor = (session: LiveTerminalSession): bigint =>
  advanceLiveTerminalSqliteInteger(session.eventHead);

const insertObserverEvent = (
  database: DatabaseSync,
  eventInput: LiveTerminalObserverEvent,
): LiveTerminalObserverEvent => {
  const event = liveTerminalObserverEventSchema.parse(eventInput);
  database
    .prepare(
      `INSERT INTO terminal_live_events(
        terminal_id, event_cursor, generation, event_type, metadata_json,
        recorded_at
      ) VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .run(
      event.terminalId,
      BigInt(event.cursor),
      event.terminalGeneration,
      event.type,
      JSON.stringify(event),
      event.recordedAt,
    );
  return event;
};

const insertRecoveryGap = (
  database: DatabaseSync,
  terminalId: string,
  recordedAt: string,
): void => {
  const session = readLiveTerminalSession(database, terminalId, {
    includeDeleted: true,
  });
  const cursor = nextCursor(session);
  const oldest = database
    .prepare(
      `SELECT CAST(MIN(event_cursor) AS TEXT) AS oldest FROM terminal_live_events
       WHERE terminal_id = ?`,
    )
    .get(terminalId) as { readonly oldest: null | string };
  insertObserverEvent(database, {
    capability: LIVE_TERMINAL_EXECUTION_CAPABILITY,
    cursor: String(cursor),
    headCursor: String(cursor),
    oldestAvailableCursor: String(oldest.oldest ?? cursor),
    reason: "cursor_expired",
    recordedAt,
    recovery: "resync-required",
    schemaVersion: "maia.terminal-observer-event/v1alpha1",
    terminalGeneration: session.generation,
    terminalId,
    type: "gap",
  });
};

const insertControllerRevoked = (
  database: DatabaseSync,
  input: {
    readonly leaseId: string;
    readonly reason: "policy" | "superseded";
    readonly recordedAt: string;
    readonly terminalId: string;
  },
): void => {
  const session = readLiveTerminalSession(database, input.terminalId, {
    includeDeleted: true,
  });
  insertObserverEvent(database, {
    capability: LIVE_TERMINAL_EXECUTION_CAPABILITY,
    cursor: String(nextCursor(session)),
    leaseId: input.leaseId,
    reason: input.reason,
    recordedAt: input.recordedAt,
    schemaVersion: "maia.terminal-observer-event/v1alpha1",
    terminalGeneration: session.generation,
    terminalId: input.terminalId,
    type: "controller-revoked",
  });
};

type RecoveryAuthorityInput = {
  readonly generation: number;
  readonly recordedAt: string;
  readonly targetStart: boolean;
  readonly terminalId: string;
};

const deleteRecoveryObservers = (
  database: DatabaseSync,
  input: RecoveryAuthorityInput,
): number =>
  Number(
    database
      .prepare(
        `DELETE FROM terminal_live_observers
         WHERE terminal_id = ? AND generation = ?`,
      )
      .run(input.terminalId, input.generation).changes,
  );

const denyRecoveryControllerRequests = (
  database: DatabaseSync,
  input: RecoveryAuthorityInput,
): void => {
  const requestRows = database
    .prepare(
      `SELECT state FROM terminal_live_controller_requests
       WHERE terminal_id = ? AND generation = ?
         AND state IN ('pending', 'ready')
       ORDER BY requested_at, controller_request_id`,
    )
    .all(input.terminalId, input.generation)
    .map((row) => decodeControllerRequestRow(row));
  requestRows.forEach((request) => {
    transitionControllerRequest(request.state, { type: "deny" });
  });
  if (requestRows.length === 0) return;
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

type RecoveryControllerLease = typeof controllerLeaseRowSchema.Type;

const readRecoveryControllerLease = (
  database: DatabaseSync,
  input: RecoveryAuthorityInput,
): RecoveryControllerLease | undefined => {
  const row = database
    .prepare(
      `SELECT lease_id AS leaseId, CAST(revision AS TEXT) AS revision
       FROM terminal_live_controller_leases
       WHERE terminal_id = ? AND generation = ? AND state = 'active'`,
    )
    .get(input.terminalId, input.generation);
  return row === undefined ? undefined : decodeControllerLeaseRow(row);
};

const revokeRecoveryControllerLease = (
  database: DatabaseSync,
  input: RecoveryAuthorityInput,
): RecoveryControllerLease | undefined => {
  const lease = readRecoveryControllerLease(database, input);
  if (lease === undefined) return undefined;
  const state = transitionControllerLease("active", { type: "revoke" });
  const revision = advanceLiveTerminalSqliteInteger(lease.revision);
  database
    .prepare(
      `UPDATE terminal_live_controller_leases
       SET state = ?, revision = ?, updated_at = ?
       WHERE lease_id = ? AND revision = ?`,
    )
    .run(
      state,
      revision,
      input.recordedAt,
      lease.leaseId,
      BigInt(lease.revision),
    );
  return lease;
};

const recoveryEvidenceNeedsGap = (
  database: DatabaseSync,
  input: {
    readonly leasePresent: boolean;
    readonly observerCount: number;
    readonly terminalId: string;
  },
): boolean => {
  const gapAlreadyRequired = input.observerCount > 0;
  const requiredSlots =
    1 + (gapAlreadyRequired ? 1 : 0) + (input.leasePresent ? 1 : 0);
  const retentionGapRequired = liveTerminalRetentionInternals.reserveEventSlots(
    database,
    {
      gapAlreadyRequired,
      maximumEvents:
        liveTerminalRetentionInternals.productionPolicy.maximumEvents,
      requiredSlots,
      terminalId: input.terminalId,
    },
  );
  return gapAlreadyRequired || retentionGapRequired;
};

const insertRecoveryAuthorityEvidence = (
  database: DatabaseSync,
  input: RecoveryAuthorityInput & {
    readonly lease?: RecoveryControllerLease;
    readonly observerCount: number;
  },
): void => {
  const { lease, observerCount, recordedAt, targetStart, terminalId } = input;
  if (
    recoveryEvidenceNeedsGap(database, {
      leasePresent: lease !== undefined,
      observerCount,
      terminalId,
    })
  ) {
    insertRecoveryGap(database, terminalId, recordedAt);
  }
  if (lease !== undefined) {
    insertControllerRevoked(database, {
      leaseId: lease.leaseId,
      reason: targetStart ? "superseded" : "policy",
      recordedAt,
      terminalId,
    });
  }
};

const revokeSourceAuthority = (
  database: DatabaseSync,
  input: RecoveryAuthorityInput,
): LiveTerminalSession => {
  const current = readLiveTerminalSession(database, input.terminalId, {
    includeDeleted: true,
  });
  if (current.generation !== input.generation) {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The live Terminal recovery authority generation is stale.",
    );
  }
  const observerCount = deleteRecoveryObservers(database, input);
  denyRecoveryControllerRequests(database, input);
  const lease = revokeRecoveryControllerLease(database, input);
  insertRecoveryAuthorityEvidence(database, {
    ...input,
    lease,
    observerCount,
  });
  return readLiveTerminalSession(database, input.terminalId, {
    includeDeleted: true,
  });
};

const projectedRestartTerminal = (
  current: LiveTerminalSession,
  mutation: UnfinishedMutationRow,
  recordedAt: string,
): LiveTerminalSession => {
  const targetStart = mutation.effectPhase === "target-start";
  if (
    mutation.plannedTargetGeneration !== mutation.generation + 1 ||
    (targetStart && current.cleanup.state !== "known_identity_members_complete")
  ) {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The unfinished restart generation is invalid.",
    );
  }
  transitionLiveTerminalRecovery(current, targetStart);
  return liveTerminalSessionSchema.parse({
    ...current,
    cleanup: unknownCleanup(
      targetStart ? "native_acknowledgement_lost" : "node_restarted",
    ),
    eventHead: String(nextCursor(current)),
    generation: targetStart
      ? mutation.plannedTargetGeneration
      : mutation.generation,
    revision: String(advanceLiveTerminalSqliteInteger(current.revision)),
    state: "disconnected",
    updatedAt: recordedAt,
  });
};

const outcomeUnknownBase = (mutation: UnfinishedMutationRow) => ({
  capability: LIVE_TERMINAL_EXECUTION_CAPABILITY,
  commandId: mutation.commandId,
  mutationSequence: mutation.mutationSequence,
  outcome: "outcome_unknown" as const,
  reconciliation: "terminal.mutation.reconcile-required" as const,
  replay: "forbidden" as const,
  terminalId: mutation.terminalId,
});

const restartOutcomeUnknown = (
  current: LiveTerminalSession,
  mutation: UnfinishedMutationRow,
  recordedAt: string,
): LiveTerminalMutationOutcomeUnknown => {
  if (
    mutation.method !== "terminal.session.restart" ||
    mutation.plannedTargetGeneration === null ||
    mutation.targetAttempt === null
  ) {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The unfinished restart identity is incomplete.",
    );
  }
  return liveTerminalMutationOutcomeUnknownSchema.parse({
    ...outcomeUnknownBase(mutation),
    effectPhase: mutation.effectPhase,
    method: mutation.method,
    operation: "restart",
    plannedTargetTerminalGeneration: mutation.plannedTargetGeneration,
    sourceTerminalGeneration: mutation.generation,
    targetAttempt: mutation.targetAttempt,
    terminal: projectedRestartTerminal(current, mutation, recordedAt),
  });
};

const writeOutcomeUnknown = (
  mutation: UnfinishedMutationRow,
): LiveTerminalMutationOutcomeUnknown => {
  if (
    mutation.method !== "terminal.input.write" ||
    mutation.inputId === null ||
    mutation.inputSequence === null ||
    mutation.inputByteLength === null ||
    mutation.inputDigest === null ||
    mutation.nativeOperationSequence === null
  ) {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The unfinished Terminal input identity is incomplete.",
    );
  }
  return liveTerminalMutationOutcomeUnknownSchema.parse({
    ...outcomeUnknownBase(mutation),
    byteLength: mutation.inputByteLength,
    inputId: mutation.inputId,
    inputSequence: mutation.inputSequence,
    method: mutation.method,
    nativeOperationSequence: mutation.nativeOperationSequence,
    operation: "write",
    sha256: mutation.inputDigest,
    terminalGeneration: mutation.generation,
  });
};

const outcomeUnknown = (
  current: LiveTerminalSession,
  mutation: UnfinishedMutationRow,
  recordedAt: string,
): LiveTerminalMutationOutcomeUnknown => {
  if (mutation.method === "terminal.session.restart") {
    return restartOutcomeUnknown(current, mutation, recordedAt);
  }
  if (mutation.method === "terminal.input.write") {
    return writeOutcomeUnknown(mutation);
  }
  if (mutation.nativeOperationSequence === null) {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The unfinished native Terminal mutation sequence is missing.",
    );
  }
  return liveTerminalMutationOutcomeUnknownSchema.parse({
    ...outcomeUnknownBase(mutation),
    method: mutation.method,
    nativeOperationSequence: mutation.nativeOperationSequence,
    operation: operationForMethod(mutation.method),
    terminalGeneration: mutation.generation,
  });
};

type UnknownReceiptInput = {
  readonly mutation: UnfinishedMutationRow;
  readonly recordedAt: string;
  readonly result: LiveTerminalMutationOutcomeUnknown;
};

const requireUnknownReceiptAbsent = (
  database: DatabaseSync,
  commandId: string,
): void => {
  if (
    database
      .prepare(`SELECT 1 FROM command_receipts WHERE command_id = ?`)
      .get(commandId) !== undefined
  ) {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "An unfinished live Terminal mutation already has a receipt.",
    );
  }
};

const insertCommandUnknownReceipt = (
  database: DatabaseSync,
  input: UnknownReceiptInput,
): void => {
  const { mutation, recordedAt, result } = input;
  database
    .prepare(
      `INSERT INTO command_receipts(
        command_id, receipt_id, method, request_digest, result_json,
        event_cursor, created_at, actor_id, target_type, target_id
      ) VALUES (?, ?, ?, ?, ?, 0, ?, 'actor_local_user', 'terminal', ?)`,
    )
    .run(
      mutation.commandId,
      `receipt_${randomUUID().replaceAll("-", "")}`,
      mutation.method,
      mutation.requestDigest,
      JSON.stringify(result),
      recordedAt,
      mutation.terminalId,
    );
};

const nextTerminalAggregateRevision = (
  database: DatabaseSync,
  terminalId: string,
): bigint => {
  const revisionStatement = database.prepare(
    `SELECT revision FROM aggregate_revisions
     WHERE aggregate_type = 'terminal' AND aggregate_id = ?`,
  );
  revisionStatement.setReadBigInts(true);
  const revisionRow = revisionStatement.get(terminalId) as
    undefined | { readonly revision: bigint };
  return advanceLiveTerminalSqliteInteger(revisionRow?.revision ?? 0n);
};

const insertOutcomeUnknownDomainEvent = (
  database: DatabaseSync,
  input: UnknownReceiptInput & { readonly aggregateRevision: bigint },
): bigint => {
  const { aggregateRevision, mutation, recordedAt } = input;
  return appendEvent(database, {
    aggregateId: mutation.terminalId,
    aggregateSequence: aggregateRevision,
    aggregateType: "terminal",
    commandId: mutation.commandId,
    kind: "terminal.mutation.outcome-unknown",
    payloadJson: JSON.stringify({
      effectPhase: mutation.effectPhase,
      generation: mutation.generation,
      mutationSequence: mutation.mutationSequence,
      terminalId: mutation.terminalId,
    }),
    recordedAt,
    version: 1,
  }).sequence;
};

const persistReceiptEventCursor = (
  database: DatabaseSync,
  input: {
    readonly aggregateRevision: bigint;
    readonly commandId: string;
    readonly eventCursor: bigint | number;
    readonly terminalId: string;
  },
): void => {
  database
    .prepare(
      `INSERT INTO aggregate_revisions(aggregate_type, aggregate_id, revision)
       VALUES ('terminal', ?, ?)
       ON CONFLICT(aggregate_type, aggregate_id)
       DO UPDATE SET revision = excluded.revision`,
    )
    .run(input.terminalId, input.aggregateRevision);
  database
    .prepare(
      `UPDATE command_receipts SET event_cursor = ?, aggregate_revision = ?
       WHERE command_id = ?`,
    )
    .run(input.eventCursor, input.aggregateRevision, input.commandId);
};

const insertUnknownReceipt = (
  database: DatabaseSync,
  input: UnknownReceiptInput,
): void => {
  requireUnknownReceiptAbsent(database, input.mutation.commandId);
  insertCommandUnknownReceipt(database, input);
  const aggregateRevision = nextTerminalAggregateRevision(
    database,
    input.mutation.terminalId,
  );
  const eventCursor = insertOutcomeUnknownDomainEvent(database, {
    ...input,
    aggregateRevision,
  });
  persistReceiptEventCursor(database, {
    aggregateRevision,
    commandId: input.mutation.commandId,
    eventCursor,
    terminalId: input.mutation.terminalId,
  });
};

const markMutationOutcomeUnknown = (
  database: DatabaseSync,
  mutation: UnfinishedMutationRow,
  recordedAt: string,
): void => {
  database
    .prepare(
      `UPDATE terminal_live_mutations
       SET dispatch_state = 'outcome_unknown', unknown_reason = ?,
         updated_at = ? WHERE command_id = ?`,
    )
    .run(
      mutation.method === "terminal.session.restart" &&
        mutation.effectPhase === "target-start"
        ? "native_acknowledgement_lost"
        : "node_restarted",
      recordedAt,
      mutation.commandId,
    );
};

type DisconnectSessionInput = {
  readonly recordedAt: string;
  readonly targetGeneration: number;
  readonly targetStart: boolean;
};

const requireSingleRecoveryUpdate = (changes: bigint | number): void => {
  if (changes === 1 || changes === 1n) return;
  throw makeNodeRuntimeError(
    "storage_conflict",
    "The live Terminal recovery projection changed concurrently.",
    true,
  );
};

const persistDisconnectedSession = (
  database: DatabaseSync,
  current: LiveTerminalSession,
  input: DisconnectSessionInput,
): void => {
  const { recordedAt, targetGeneration, targetStart } = input;
  const reason = targetStart ? "native_acknowledgement_lost" : "node_restarted";
  const revision = advanceLiveTerminalSqliteInteger(current.revision);
  const update = database
    .prepare(
      `UPDATE terminal_live_sessions
       SET generation = ?, state = 'disconnected', cleanup_state = 'unknown',
         cleanup_reason = ?, cleanup_failure = NULL, revision = ?, updated_at = ?
       WHERE terminal_id = ? AND generation = ? AND revision = ?`,
    )
    .run(
      targetGeneration,
      reason,
      revision,
      recordedAt,
      current.id,
      current.generation,
      BigInt(current.revision),
    );
  requireSingleRecoveryUpdate(update.changes);
};

type LifecycleRecoveryInput = {
  readonly previous: LiveTerminalSession;
  readonly recordedAt: string;
  readonly targetStart: boolean;
};

const makeLifecycleTransitionEvent = (
  current: LiveTerminalSession,
  input: LifecycleRecoveryInput,
): LiveTerminalObserverEvent => {
  const cursor = nextCursor(current);
  const terminal = liveTerminalSessionSchema.parse({
    ...current,
    eventHead: String(cursor),
  });
  return liveTerminalObserverEventSchema.parse({
    capability: LIVE_TERMINAL_EXECUTION_CAPABILITY,
    cursor: String(cursor),
    previousCleanup: input.previous.cleanup,
    previousGeneration: input.previous.generation,
    previousRevision: input.previous.revision,
    previousState: input.previous.state,
    recordedAt: input.recordedAt,
    schemaVersion: "maia.terminal-observer-event/v1alpha1",
    terminal,
    terminalGeneration: terminal.generation,
    terminalId: terminal.id,
    transition: input.targetStart
      ? "generation-outcome-unknown"
      : "state-changed",
    type: "lifecycle-transition",
  });
};

const insertLifecycleTransition = (
  database: DatabaseSync,
  input: LifecycleRecoveryInput,
): LiveTerminalSession => {
  const current = readLiveTerminalSession(database, input.previous.id, {
    includeDeleted: true,
  });
  insertObserverEvent(database, makeLifecycleTransitionEvent(current, input));
  return readLiveTerminalSession(database, input.previous.id, {
    includeDeleted: true,
  });
};

/**
 * Disconnects a live Terminal and records the transition. One its process
 * settlement already ended keeps its state and gets no transition event.
 */
const settleRecoveredSession = (
  database: DatabaseSync,
  current: LiveTerminalSession,
  input: DisconnectSessionInput,
): LiveTerminalSession | undefined => {
  const next = transitionLiveTerminalRecovery(current, input.targetStart);
  if (next === "endedOutcomeUnknown") return undefined;
  persistDisconnectedSession(database, current, input);
  return insertLifecycleTransition(database, {
    previous: current,
    recordedAt: input.recordedAt,
    targetStart: input.targetStart,
  });
};

const targetGenerationForRecovery = (
  mutation: UnfinishedMutationRow,
  targetStart: boolean,
): number => {
  if (!targetStart) return mutation.generation;
  if (mutation.plannedTargetGeneration !== mutation.generation + 1) {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The recovered Terminal target generation is invalid.",
    );
  }
  return mutation.plannedTargetGeneration;
};

const requireRestartReceiptProjection = (
  mutation: UnfinishedMutationRow,
  result: LiveTerminalMutationOutcomeUnknown,
  terminal: LiveTerminalSession | undefined,
): void => {
  if (
    mutation.method === "terminal.session.restart" &&
    (terminal === undefined ||
      !("terminal" in result) ||
      result.terminal.revision !== terminal.revision ||
      result.terminal.eventHead !== terminal.eventHead ||
      result.terminal.generation !== terminal.generation)
  ) {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The recovered live Terminal receipt projection is inconsistent.",
    );
  }
};

const recoverMutation = (
  database: DatabaseSync,
  mutation: UnfinishedMutationRow,
  recordedAt: string,
): void => {
  const targetStart = mutation.effectPhase === "target-start";
  const current = revokeSourceAuthority(database, {
    generation: mutation.generation,
    recordedAt,
    targetStart,
    terminalId: mutation.terminalId,
  });
  const result = outcomeUnknown(current, mutation, recordedAt);
  insertUnknownReceipt(database, { mutation, recordedAt, result });
  markMutationOutcomeUnknown(database, mutation, recordedAt);
  const terminal = settleRecoveredSession(database, current, {
    recordedAt,
    targetGeneration: targetGenerationForRecovery(mutation, targetStart),
    targetStart,
  });
  requireRestartReceiptProjection(mutation, result, terminal);
};

const readUnownedRunningTerminalIds = (
  database: DatabaseSync,
  kept: ReadonlySet<string>,
): readonly string[] =>
  database
    .prepare(
      `SELECT session.terminal_id AS terminalId
       FROM terminal_live_sessions session
       WHERE session.state = 'running' AND session.deleted_at IS NULL
         AND NOT EXISTS (
           SELECT 1 FROM terminal_live_mutations mutation
           WHERE mutation.terminal_id = session.terminal_id
             AND mutation.dispatch_state IN ('prepared', 'dispatching', 'attempted')
         )
       ORDER BY session.terminal_id`,
    )
    .all()
    .map((row) => decodeTerminalIdRow(row).terminalId)
    .filter((terminalId) => !kept.has(terminalId));

const recoverUnownedRunningTerminal = (
  database: DatabaseSync,
  terminalId: string,
  recordedAt: string,
): void => {
  const initial = readLiveTerminalSession(database, terminalId, {
    includeDeleted: true,
  });
  const current = revokeSourceAuthority(database, {
    generation: initial.generation,
    recordedAt,
    targetStart: false,
    terminalId,
  });
  settleRecoveredSession(database, current, {
    recordedAt,
    targetGeneration: current.generation,
    targetStart: false,
  });
};

const adoptionPointRowSchema = Schema.Struct({
  generation: Schema.Number,
  head: Schema.NumberFromString,
});
const decodeAdoptionPointRow = Schema.decodeUnknownSync(adoptionPointRowSchema);

/**
 * Where a running Terminal stands for a Node that adopts it: the generation
 * and the last native operation the database acknowledged. The next operation
 * to the helper carries the sequence after it.
 */
export type LiveTerminalAdoptionPoint = {
  readonly generation: number;
  readonly nativeOperationSequence: number;
};

/** The adoption point of a running Terminal; none for an absent, ended or deleted one. */
export const readLiveTerminalAdoptionPoint = (
  database: DatabaseSync,
  terminalId: string,
): LiveTerminalAdoptionPoint | undefined => {
  const row = database
    .prepare(
      `SELECT generation, CAST(native_operation_head AS TEXT) AS head
       FROM terminal_live_sessions
       WHERE terminal_id = ? AND state = 'running' AND deleted_at IS NULL`,
    )
    .get(terminalId);
  if (row === undefined) return undefined;
  const { generation, head } = decodeAdoptionPointRow(row);
  return { generation, nativeOperationSequence: head };
};

export type RecoverLiveTerminalAuthorityResult = {
  readonly recoveredCommandIds: readonly string[];
};

/**
 * Disconnects what a Node restart left without an owner. A running Terminal
 * whose helper may still hold its tree (`kept`: the Terminals with an adoption
 * record) and that has no unfinished mutation stays running for the start-up
 * adoption; an unfinished mutation leaves its native outcome unknown, so
 * recovery disconnects that Terminal as before.
 */
export const recoverLiveTerminalAuthorityAfterNodeRestart = (
  database: DatabaseSync,
  recordedAtInput: string,
  kept: ReadonlySet<string> = new Set(),
): RecoverLiveTerminalAuthorityResult => {
  const recordedAt = validateLiveTerminalRecordedAt(recordedAtInput);
  database.exec("BEGIN IMMEDIATE");
  try {
    const mutations = readUnfinishedMutations(database);
    mutations.forEach((mutation) => {
      recoverMutation(database, mutation, recordedAt);
    });
    const terminalIds = readUnownedRunningTerminalIds(database, kept);
    terminalIds.forEach((terminalId) => {
      recoverUnownedRunningTerminal(database, terminalId, recordedAt);
    });
    database.exec("COMMIT");
    return {
      recoveredCommandIds: mutations.map((mutation) => mutation.commandId),
    };
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
};
