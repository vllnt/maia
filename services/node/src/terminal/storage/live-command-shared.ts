import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import {
  type LiveTerminalMutationReceipt,
  liveTerminalMutationReceiptSchema,
  type LiveTerminalSession,
  liveTerminalSessionSchema,
} from "@maiaos/protocol";
import { Schema } from "effect";

import { makeNodeRuntimeError } from "../../runtime/errors.js";
import type {
  PersistedCommand,
  PersistedCommandResult,
} from "../../storage/journal/journal.js";
import {
  transitionLiveTerminalCreateFailureCleanup,
  transitionLiveTerminalSession,
} from "../live-lifecycle.js";

import { readLiveTerminalMutation } from "./live-mutations.js";
import {
  LIVE_TERMINAL_EXECUTION_CAPABILITY,
  readLiveTerminalSession,
} from "./live-record.js";
import { TERMINAL_AGGREGATE_TYPE } from "./record.js";
import { advanceLiveTerminalSqliteInteger } from "./sqlite-counter.js";

export const LOCAL_USER_ACTOR_ID = "actor_local_user";

export const activatedMutationMethodSchema = Schema.Literals([
  "terminal.create",
  "terminal.controller.request",
  "terminal.controller.acquire",
  "terminal.controller.release",
  "terminal.input.write",
  "terminal.session.resize",
  "terminal.session.signal",
  "terminal.session.close",
]);

export type ActivatedMutationMethod = typeof activatedMutationMethodSchema.Type;

export const withImmediateTransaction = <TValue>(
  database: DatabaseSync,
  operation: () => TValue,
): TValue => {
  database.exec("BEGIN IMMEDIATE");
  try {
    const value = operation();
    database.exec("COMMIT");
    return value;
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
};

export const digestJson = (value: unknown): string =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");

export const newId = (prefix: string): string =>
  `${prefix}_${randomUUID().replaceAll("-", "")}`;

export const plusMilliseconds = (
  recordedAt: string,
  milliseconds: number,
): string => new Date(Date.parse(recordedAt) + milliseconds).toISOString();

export const receiptDelivery = (
  persisted: PersistedCommandResult,
): "duplicate" | "new" => (persisted.duplicate ? "duplicate" : "new");

type LifecycleTransition =
  | "create-failure-cleanup"
  | "generation-outcome-unknown"
  | "generation-started"
  | "state-changed";

type LifecycleEventInput = {
  readonly database: DatabaseSync;
  readonly previous: LiveTerminalSession;
  readonly recordedAt: string;
  readonly transition: LifecycleTransition;
};

const makeLifecycleEvent = (
  terminal: LiveTerminalSession,
  input: LifecycleEventInput,
  cursor: bigint,
) => ({
  capability: LIVE_TERMINAL_EXECUTION_CAPABILITY,
  cursor: cursor.toString(),
  previousCleanup: input.previous.cleanup,
  previousGeneration: input.previous.generation,
  previousRevision: input.previous.revision,
  previousState: input.previous.state,
  recordedAt: input.recordedAt,
  schemaVersion: "maia.terminal-observer-event/v1alpha1",
  terminal,
  terminalGeneration: terminal.generation,
  terminalId: terminal.id,
  transition: input.transition,
  type: "lifecycle-transition",
});

const insertLifecycleEvent = (
  input: LifecycleEventInput,
): LiveTerminalSession => {
  const current = readLiveTerminalSession(input.database, input.previous.id);
  const cursor = advanceLiveTerminalSqliteInteger(current.eventHead);
  const terminal = liveTerminalSessionSchema.parse({
    ...current,
    eventHead: cursor.toString(),
  });
  const event = makeLifecycleEvent(terminal, input, cursor);
  input.database
    .prepare(
      `INSERT INTO terminal_live_events(
        terminal_id, event_cursor, generation, event_type, metadata_json,
        recorded_at
      ) VALUES (?, ?, ?, 'lifecycle-transition', ?, ?)`,
    )
    .run(
      terminal.id,
      cursor,
      terminal.generation,
      JSON.stringify(event),
      input.recordedAt,
    );
  return readLiveTerminalSession(input.database, terminal.id);
};

export const lifecycleEvent = (
  database: DatabaseSync,
  previous: LiveTerminalSession,
  recordedAt: string,
): LiveTerminalSession => {
  const current = readLiveTerminalSession(database, previous.id);
  transitionLiveTerminalSession(previous.state, current.state);
  return insertLifecycleEvent({
    database,
    previous,
    recordedAt,
    transition: "state-changed",
  });
};

export const createFailureCleanupLifecycleEvent = (
  database: DatabaseSync,
  previous: LiveTerminalSession,
  recordedAt: string,
): LiveTerminalSession => {
  const current = readLiveTerminalSession(database, previous.id);
  if (
    previous.state !== "creating" ||
    previous.cleanup.state !== "pending" ||
    current.state !== "exited" ||
    current.cleanup.state !== "known_identity_members_complete"
  ) {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The failed Terminal create cleanup projection is invalid.",
    );
  }
  transitionLiveTerminalCreateFailureCleanup();
  return insertLifecycleEvent({
    database,
    previous,
    recordedAt,
    transition: "create-failure-cleanup",
  });
};

type LiveTerminalMutationReceiptFields =
  LiveTerminalMutationReceipt extends infer TReceipt
    ? TReceipt extends LiveTerminalMutationReceipt
      ? Omit<
          TReceipt,
          "actorId" | "delivery" | "receiptId" | "recordedAt" | "schemaVersion"
        >
      : never
    : never;

export const makeReceipt = (
  persisted: PersistedCommandResult,
  fields: LiveTerminalMutationReceiptFields,
): LiveTerminalMutationReceipt =>
  liveTerminalMutationReceiptSchema.parse({
    ...fields,
    actorId: LOCAL_USER_ACTOR_ID,
    delivery: receiptDelivery(persisted),
    receiptId: persisted.receiptId,
    recordedAt: persisted.createdAt,
    schemaVersion: "maia.terminal-mutation/v1alpha1",
  });

export const commandForResult = (input: {
  readonly commandId: string;
  readonly expectedRevision: bigint;
  readonly method: ActivatedMutationMethod;
  readonly requestDigest: string;
  readonly result: unknown;
  readonly terminalId: string;
}): PersistedCommand => ({
  actorId: LOCAL_USER_ACTOR_ID,
  aggregateId: input.terminalId,
  aggregateType: TERMINAL_AGGREGATE_TYPE,
  commandId: input.commandId,
  eventPayloadJson: JSON.stringify({
    mutation: input.method,
    terminalId: input.terminalId,
  }),
  eventType: `${input.method}.recorded`,
  expectedRevision: input.expectedRevision,
  method: input.method,
  requestDigest: input.requestDigest,
  resultJson: JSON.stringify(input.result),
  targetId: input.terminalId,
  targetType: TERMINAL_AGGREGATE_TYPE,
});

type AcknowledgedMutationInput = {
  readonly acknowledgedByteLength?: number;
  readonly acknowledgement: unknown;
  readonly acknowledgementKind:
    | "cleanup-known"
    | "process-started"
    | "pty-resized"
    | "pty-write-accepted"
    | "signal-delivered";
  readonly commandId: string;
  readonly recordedAt: string;
};

const persistAcknowledgedMutation = (
  database: DatabaseSync,
  input: AcknowledgedMutationInput,
): void => {
  const nullValue: null = JSON.parse("null");
  database
    .prepare(
      `UPDATE terminal_live_mutations
       SET dispatch_state = 'acknowledged',
         acknowledgement_command_id = command_id,
         acknowledgement_kind = ?, acknowledgement_digest = ?,
         acknowledged_byte_length = ?, updated_at = ?
       WHERE command_id = ? AND dispatch_state = 'attempted'`,
    )
    .run(
      input.acknowledgementKind,
      digestJson(input.acknowledgement),
      input.acknowledgedByteLength ?? nullValue,
      input.recordedAt,
      input.commandId,
    );
};

export const updateAcknowledgedMutation = (
  database: DatabaseSync,
  input: AcknowledgedMutationInput,
): void => {
  persistAcknowledgedMutation(database, input);
  const updated = readLiveTerminalMutation(database, input.commandId);
  if (updated.dispatchState !== "acknowledged") {
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The native Terminal acknowledgement is stale.",
      true,
    );
  }
};

export const liveTerminalCommandRequestDigest = (
  method: string,
  parameters: unknown,
): string => digestJson([method, parameters]);

export const liveTerminalCommandInternals = {
  digestJson,
  lifecycleEvent,
} as const;
