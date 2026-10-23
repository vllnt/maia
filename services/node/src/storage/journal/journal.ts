import { Buffer } from "node:buffer";
import { randomUUID } from "node:crypto";
import type { DatabaseSync, StatementSync } from "node:sqlite";

import {
  MAX_NODE_API_OBSERVATION_BATCH_RECORDS,
  type NodeApiObservationRecord,
  nodeApiObservationRecordSchema,
} from "@maiaos/protocol";
import { Schema } from "effect";

import { makeNodeRuntimeError } from "../../runtime/errors/index.js";

import { advanceSignedSqliteInteger } from "./sqlite-integer.js";

const MAX_EVENT_PAGE_SIZE = 100;
const MAX_JSON_BYTES = 64 * 1024;

const identifierSchema = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(128),
  Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/u),
);
const digestSchema = Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u));
const jsonTextSchema = Schema.String.check(Schema.isMaxLength(MAX_JSON_BYTES));

export const persistedCommandSchema = Schema.Struct({
  actorId: identifierSchema,
  aggregateId: identifierSchema,
  aggregateType: identifierSchema,
  commandId: identifierSchema,
  eventPayloadJson: jsonTextSchema,
  eventType: identifierSchema,
  expectedRevision: Schema.BigInt.check(
    Schema.isGreaterThanOrEqualToBigInt(0n),
  ),
  method: identifierSchema,
  requestDigest: digestSchema,
  resultJson: jsonTextSchema,
  targetId: identifierSchema,
  targetType: identifierSchema,
});

export type PersistedCommand = typeof persistedCommandSchema.Type;

export type PersistedCommandResult = {
  readonly actorId: string;
  readonly aggregateRevision: string;
  readonly createdAt: string;
  readonly duplicate: boolean;
  readonly eventCursor: string;
  readonly method: string;
  readonly receiptId: string;
  readonly resultJson: string;
  readonly targetId: string;
  readonly targetType: string;
};

export type PersistedEvent = {
  readonly aggregateId: string;
  readonly aggregateSequence: string;
  readonly aggregateType: string;
  readonly commandId: string;
  readonly cursor: string;
  readonly eventType: string;
  readonly payloadJson: string;
  readonly recordedAt: string;
};

export type PersistedFollowUpEvent = {
  readonly aggregateId: string;
  readonly aggregateType: string;
  readonly commandId: string;
  readonly eventPayloadJson: string;
  readonly eventType: string;
  readonly expectedRevision: bigint;
};

export type EventJournalSnapshot = {
  readonly aggregates: readonly {
    readonly aggregateId: string;
    readonly aggregateType: string;
    readonly revision: string;
  }[];
  readonly eventCursor: string;
  readonly oldestAvailableEventCursor: string;
};

type AggregateEventPageInput = {
  readonly afterAggregateSequence: string;
  readonly aggregateId: string;
  readonly aggregateType: string;
  readonly limit: number;
};

type ReceiptRow = {
  readonly actorId: string;
  readonly aggregateRevision: bigint;
  readonly createdAt: string;
  readonly eventCursor: bigint;
  readonly method: string;
  readonly receiptId: string;
  readonly requestDigest: string;
  readonly resultJson: string;
  readonly targetId: string;
  readonly targetType: string;
};

const receiptRowSchema = Schema.Struct({
  actorId: Schema.String,
  aggregateRevision: Schema.BigInt,
  createdAt: Schema.String,
  eventCursor: Schema.BigInt,
  method: Schema.String,
  receiptId: Schema.String,
  requestDigest: Schema.String,
  resultJson: Schema.String,
  targetId: Schema.String,
  targetType: Schema.String,
});
const decodeReceiptRow = Schema.decodeUnknownSync(receiptRowSchema);
const revisionRowSchema = Schema.Struct({ revision: Schema.BigInt });
const decodeRevisionRow = Schema.decodeUnknownSync(revisionRowSchema);
const eventHeadRowSchema = Schema.Struct({
  eventCursor: Schema.NullOr(Schema.BigInt),
  oldestAvailableEventCursor: Schema.NullOr(Schema.BigInt),
});
const decodeEventHeadRow = Schema.decodeUnknownSync(eventHeadRowSchema);
const eventRowSchema = Schema.Struct({
  aggregateId: Schema.String,
  aggregateSequence: Schema.BigInt,
  aggregateType: Schema.String,
  commandId: Schema.String,
  cursor: Schema.BigInt,
  eventType: Schema.String,
  payloadJson: Schema.String,
  recordedAt: Schema.String,
});
const decodeEventRow = Schema.decodeUnknownSync(eventRowSchema);
const aggregateIdentitySchema = Schema.Struct({
  aggregateId: identifierSchema,
  aggregateType: identifierSchema,
});
const decodeAggregateIdentity = Schema.decodeUnknownSync(
  aggregateIdentitySchema,
);

const statementWithBigInts = (
  database: DatabaseSync,
  sql: string,
): StatementSync => {
  const statement = database.prepare(sql);
  statement.setReadBigInts(true);
  return statement;
};

const findReceipt = (
  database: DatabaseSync,
  commandId: string,
): ReceiptRow | undefined => {
  const statement = statementWithBigInts(
    database,
    `SELECT receipt_id AS receiptId, method, actor_id AS actorId,
      request_digest AS requestDigest, result_json AS resultJson,
      event_cursor AS eventCursor, created_at AS createdAt,
      target_type AS targetType, target_id AS targetId,
      (SELECT aggregate_sequence FROM domain_events
       WHERE global_sequence = command_receipts.event_cursor)
       AS aggregateRevision
     FROM command_receipts WHERE command_id = ?`,
  );
  const row = statement.get(commandId);
  return row === undefined ? undefined : decodeReceiptRow(row);
};

const duplicateResult = (
  row: ReceiptRow,
  input: Pick<
    PersistedCommand,
    "actorId" | "commandId" | "method" | "requestDigest"
  >,
): PersistedCommandResult => {
  if (
    row.actorId !== input.actorId ||
    row.method !== input.method ||
    row.requestDigest !== input.requestDigest
  ) {
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The command identifier was already used for different input.",
    );
  }
  return {
    actorId: row.actorId,
    aggregateRevision: row.aggregateRevision.toString(),
    createdAt: row.createdAt,
    duplicate: true,
    eventCursor: row.eventCursor.toString(),
    method: row.method,
    receiptId: row.receiptId,
    resultJson: row.resultJson,
    targetId: row.targetId,
    targetType: row.targetType,
  };
};

export const findPersistedCommand = (
  database: DatabaseSync,
  input: Pick<
    PersistedCommand,
    "actorId" | "commandId" | "method" | "requestDigest"
  >,
): PersistedCommandResult | undefined => {
  const row = findReceipt(database, input.commandId);
  return row === undefined ? undefined : duplicateResult(row, input);
};

const receiptResult = (row: ReceiptRow): PersistedCommandResult => ({
  actorId: row.actorId,
  aggregateRevision: row.aggregateRevision.toString(),
  createdAt: row.createdAt,
  duplicate: false,
  eventCursor: row.eventCursor.toString(),
  method: row.method,
  receiptId: row.receiptId,
  resultJson: row.resultJson,
  targetId: row.targetId,
  targetType: row.targetType,
});

export const getPersistedCommand = (
  database: DatabaseSync,
  commandId: string,
): PersistedCommandResult | undefined => {
  const row = findReceipt(database, commandId);
  return row === undefined ? undefined : receiptResult(row);
};

const readAggregateRevision = (
  database: DatabaseSync,
  input: Pick<PersistedCommand, "aggregateId" | "aggregateType">,
): bigint => {
  const statement = statementWithBigInts(
    database,
    `SELECT revision FROM aggregate_revisions
     WHERE aggregate_type = ? AND aggregate_id = ?`,
  );
  const row = statement.get(input.aggregateType, input.aggregateId);
  return row === undefined ? 0n : decodeRevisionRow(row).revision;
};

const validateJsonText = (value: string, label: string): void => {
  if (Buffer.byteLength(value, "utf8") > MAX_JSON_BYTES) {
    throw makeNodeRuntimeError(
      "storage_failed",
      `${label} exceeds the storage payload limit.`,
    );
  }
  JSON.parse(value);
};

type JournalWrite = {
  readonly database: DatabaseSync;
  readonly input: PersistedCommand;
  readonly recordedAt: string;
};

const insertReceipt = (write: JournalWrite, receiptId: string): void => {
  write.database
    .prepare(
      `INSERT INTO command_receipts(
        command_id, receipt_id, method, request_digest, result_json,
        event_cursor, created_at, actor_id, target_type, target_id
      ) VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?, ?)`,
    )
    .run(
      write.input.commandId,
      receiptId,
      write.input.method,
      write.input.requestDigest,
      write.input.resultJson,
      write.recordedAt,
      write.input.actorId,
      write.input.targetType,
      write.input.targetId,
    );
};

const insertEvent = (
  write: JournalWrite,
  aggregateRevision: bigint,
): bigint => {
  // Native row IDs must be bigint before conversion; Number loses cursor bits.
  const result = statementWithBigInts(
    write.database,
    `INSERT INTO domain_events(
        aggregate_type, aggregate_id, aggregate_sequence, event_type,
        payload_json, recorded_at, command_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    write.input.aggregateType,
    write.input.aggregateId,
    aggregateRevision,
    write.input.eventType,
    write.input.eventPayloadJson,
    write.recordedAt,
    write.input.commandId,
  );
  return BigInt(result.lastInsertRowid);
};

const updateRevision = (
  database: DatabaseSync,
  input: Pick<PersistedCommand, "aggregateId" | "aggregateType">,
  revision: bigint,
): void => {
  database
    .prepare(
      `INSERT INTO aggregate_revisions(aggregate_type, aggregate_id, revision)
       VALUES (?, ?, ?)
       ON CONFLICT(aggregate_type, aggregate_id)
       DO UPDATE SET revision = excluded.revision`,
    )
    .run(input.aggregateType, input.aggregateId, revision);
};

const updateReceiptCursor = (
  database: DatabaseSync,
  commandId: string,
  eventCursor: bigint,
): void => {
  database
    .prepare(
      "UPDATE command_receipts SET event_cursor = ? WHERE command_id = ?",
    )
    .run(eventCursor, commandId);
};

const makeNewCommandResult = (input: {
  readonly actorId: string;
  readonly aggregateRevision: bigint;
  readonly createdAt: string;
  readonly eventCursor: bigint;
  readonly method: string;
  readonly receiptId: string;
  readonly resultJson: string;
  readonly targetId: string;
  readonly targetType: string;
}): PersistedCommandResult => ({
  actorId: input.actorId,
  aggregateRevision: input.aggregateRevision.toString(),
  createdAt: input.createdAt,
  duplicate: false,
  eventCursor: input.eventCursor.toString(),
  method: input.method,
  receiptId: input.receiptId,
  resultJson: input.resultJson,
  targetId: input.targetId,
  targetType: input.targetType,
});

const commitNewCommand = (
  write: JournalWrite,
  aggregateRevision: bigint,
): PersistedCommandResult => {
  const receiptId = `receipt_${randomUUID().replaceAll("-", "")}`;
  insertReceipt(write, receiptId);
  const eventCursor = insertEvent(write, aggregateRevision);
  updateRevision(write.database, write.input, aggregateRevision);
  updateReceiptCursor(write.database, write.input.commandId, eventCursor);
  return makeNewCommandResult({
    actorId: write.input.actorId,
    aggregateRevision,
    createdAt: write.recordedAt,
    eventCursor,
    method: write.input.method,
    receiptId,
    resultJson: write.input.resultJson,
    targetId: write.input.targetId,
    targetType: write.input.targetType,
  });
};

type CommandTransaction = Omit<JournalWrite, "recordedAt"> & {
  readonly mutate: (recordedAt: string) => void;
  readonly recordedAt: (() => string) | string;
};
const noMutation = (): void => undefined;

const writeNewCommand = (
  write: CommandTransaction,
  aggregateRevision: bigint,
): PersistedCommandResult => {
  const recordedAt =
    typeof write.recordedAt === "string"
      ? write.recordedAt
      : write.recordedAt();
  write.mutate(recordedAt);
  return commitNewCommand({ ...write, recordedAt }, aggregateRevision);
};

const transactNewCommand = (
  write: CommandTransaction,
): PersistedCommandResult => {
  write.database.exec("BEGIN IMMEDIATE");
  try {
    const concurrent = findReceipt(write.database, write.input.commandId);
    if (concurrent !== undefined) {
      const duplicate = duplicateResult(concurrent, write.input);
      write.database.exec("COMMIT");
      return duplicate;
    }
    const revision = readAggregateRevision(write.database, write.input);
    if (revision !== write.input.expectedRevision) {
      throw makeNodeRuntimeError(
        "storage_conflict",
        "The aggregate revision changed before the command was committed.",
        true,
      );
    }
    const result = writeNewCommand(write, advanceSignedSqliteInteger(revision));
    write.database.exec("COMMIT");
    return result;
  } catch (error) {
    write.database.exec("ROLLBACK");
    throw error;
  }
};

export const commitCommandWithMutation = (
  write: CommandTransaction,
): PersistedCommandResult => {
  const parsed = Schema.decodeUnknownSync(persistedCommandSchema)(write.input);
  validateJsonText(parsed.eventPayloadJson, "The event payload");
  validateJsonText(parsed.resultJson, "The command result");
  const existing = findReceipt(write.database, parsed.commandId);
  return existing === undefined
    ? transactNewCommand({ ...write, input: parsed })
    : duplicateResult(existing, parsed);
};

type ReceiptMutationTransaction = JournalWrite & {
  readonly mutateAfterReceipt: (result: PersistedCommandResult) => void;
  readonly receiptId: string;
};

const commitReceiptMutationBody = (
  write: ReceiptMutationTransaction,
  aggregateRevision: bigint,
): PersistedCommandResult => {
  insertReceipt(write, write.receiptId);
  const eventCursor = insertEvent(write, aggregateRevision);
  updateRevision(write.database, write.input, aggregateRevision);
  updateReceiptCursor(write.database, write.input.commandId, eventCursor);
  const result = makeNewCommandResult({
    actorId: write.input.actorId,
    aggregateRevision,
    createdAt: write.recordedAt,
    eventCursor,
    method: write.input.method,
    receiptId: write.receiptId,
    resultJson: write.input.resultJson,
    targetId: write.input.targetId,
    targetType: write.input.targetType,
  });
  write.mutateAfterReceipt(result);
  return result;
};

const transactNewCommandWithReceiptMutation = (
  write: ReceiptMutationTransaction,
): PersistedCommandResult => {
  write.database.exec("BEGIN IMMEDIATE");
  try {
    const concurrent = findReceipt(write.database, write.input.commandId);
    if (concurrent !== undefined) {
      const duplicate = duplicateResult(concurrent, write.input);
      write.database.exec("COMMIT");
      return duplicate;
    }
    const revision = readAggregateRevision(write.database, write.input);
    if (revision !== write.input.expectedRevision) {
      throw makeNodeRuntimeError(
        "storage_conflict",
        "The aggregate revision changed before the command was committed.",
        true,
      );
    }
    const aggregateRevision = advanceSignedSqliteInteger(revision);
    const result = commitReceiptMutationBody(write, aggregateRevision);
    write.database.exec("COMMIT");
    return result;
  } catch (error) {
    write.database.exec("ROLLBACK");
    throw error;
  }
};

/**
 * Live terminal mutation finality is DB-linked to command_receipts. This
 * variant inserts the canonical receipt before applying that final mutation,
 * while retaining one BEGIN IMMEDIATE transaction and the ordinary duplicate
 * semantics. The payload contains metadata; callers check the postcondition
 * in mutateAfterReceipt before COMMIT.
 */
export const commitCommandWithReceiptMutation = (
  write: ReceiptMutationTransaction,
): PersistedCommandResult => {
  const parsed = Schema.decodeUnknownSync(persistedCommandSchema)(write.input);
  validateJsonText(parsed.eventPayloadJson, "The event payload");
  validateJsonText(parsed.resultJson, "The command result");
  const existing = findReceipt(write.database, parsed.commandId);
  return existing === undefined
    ? transactNewCommandWithReceiptMutation({ ...write, input: parsed })
    : duplicateResult(existing, parsed);
};

type IdempotentCommandWrite = {
  readonly database: DatabaseSync;
  readonly input: PersistedCommand;
  readonly recordedAt: string;
  readonly sourceCommandId: string;
  readonly sourceMethod: string;
  readonly validate: () => void;
};

const requireIdempotentSource = (
  write: IdempotentCommandWrite,
  parsed: PersistedCommand,
): ReceiptRow => {
  const source = findReceipt(write.database, write.sourceCommandId);
  if (
    source?.actorId !== parsed.actorId ||
    source.method !== write.sourceMethod ||
    source.resultJson !== parsed.resultJson ||
    source.targetType !== parsed.targetType ||
    source.targetId !== parsed.targetId
  ) {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The idempotent command receipt source is invalid.",
    );
  }
  return source;
};

const persistIdempotentReceipt = (
  write: IdempotentCommandWrite,
  parsed: PersistedCommand,
  source: ReceiptRow,
): PersistedCommandResult => {
  const receiptId = `receipt_${randomUUID().replaceAll("-", "")}`;
  insertReceipt(
    { database: write.database, input: parsed, recordedAt: write.recordedAt },
    receiptId,
  );
  updateReceiptCursor(write.database, parsed.commandId, source.eventCursor);
  return makeNewCommandResult({
    actorId: parsed.actorId,
    aggregateRevision: source.aggregateRevision,
    createdAt: write.recordedAt,
    eventCursor: source.eventCursor,
    method: parsed.method,
    receiptId,
    resultJson: parsed.resultJson,
    targetId: parsed.targetId,
    targetType: parsed.targetType,
  });
};

const transactIdempotentReceipt = (
  write: IdempotentCommandWrite,
  parsed: PersistedCommand,
): PersistedCommandResult => {
  write.database.exec("BEGIN IMMEDIATE");
  try {
    const concurrent = findReceipt(write.database, parsed.commandId);
    const result =
      concurrent === undefined
        ? persistIdempotentReceipt(
            write,
            parsed,
            requireIdempotentSource(write, parsed),
          )
        : duplicateResult(concurrent, parsed);
    if (concurrent === undefined) write.validate();
    write.database.exec("COMMIT");
    return result;
  } catch (error) {
    write.database.exec("ROLLBACK");
    throw error;
  }
};

export const commitIdempotentCommandReceipt = (
  write: IdempotentCommandWrite,
): PersistedCommandResult => {
  const parsed = Schema.decodeUnknownSync(persistedCommandSchema)(write.input);
  validateJsonText(parsed.eventPayloadJson, "The event payload");
  validateJsonText(parsed.resultJson, "The command result");
  const existing = findReceipt(write.database, parsed.commandId);
  return existing === undefined
    ? transactIdempotentReceipt(write, parsed)
    : duplicateResult(existing, parsed);
};

export const commitCommandInCurrentTransaction = (
  database: DatabaseSync,
  input: Omit<PersistedCommand, "expectedRevision">,
  recordedAt: string,
): PersistedCommandResult => {
  const expectedRevision = readAggregateRevision(database, input);
  const parsed = Schema.decodeUnknownSync(persistedCommandSchema)({
    ...input,
    expectedRevision,
  });
  validateJsonText(parsed.eventPayloadJson, "The event payload");
  validateJsonText(parsed.resultJson, "The command result");
  const existing = findReceipt(database, parsed.commandId);
  if (existing !== undefined) return duplicateResult(existing, parsed);
  return commitNewCommand(
    { database, input: parsed, recordedAt },
    advanceSignedSqliteInteger(expectedRevision),
  );
};

export const commitCommand = (
  database: DatabaseSync,
  input: PersistedCommand,
  recordedAt: string,
): PersistedCommandResult =>
  commitCommandWithMutation({
    database,
    input,
    mutate: noMutation,
    recordedAt,
  });

type FollowUpWrite = {
  readonly database: DatabaseSync;
  readonly event: PersistedFollowUpEvent;
  readonly mutate: () => void;
  readonly recordedAt: string;
};
type AggregateIdentity = ReturnType<typeof decodeAggregateIdentity>;

const decodeFollowUpEvent = (event: PersistedFollowUpEvent) => {
  const identity = decodeAggregateIdentity({
    aggregateId: event.aggregateId,
    aggregateType: event.aggregateType,
  });
  const commandId = Schema.decodeUnknownSync(identifierSchema)(event.commandId);
  const eventType = Schema.decodeUnknownSync(identifierSchema)(event.eventType);
  validateJsonText(event.eventPayloadJson, "The event payload");
  if (event.expectedRevision < 0n) {
    throw makeNodeRuntimeError(
      "storage_failed",
      "The event revision is invalid.",
    );
  }
  return { commandId, eventType, identity };
};

const insertFollowUpEvent = (input: {
  readonly aggregateRevision: bigint;
  readonly commandId: string;
  readonly eventType: string;
  readonly identity: AggregateIdentity;
  readonly write: FollowUpWrite;
}) =>
  statementWithBigInts(
    input.write.database,
    `INSERT INTO domain_events(
        aggregate_type, aggregate_id, aggregate_sequence, event_type,
        payload_json, recorded_at, command_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    input.identity.aggregateType,
    input.identity.aggregateId,
    input.aggregateRevision,
    input.eventType,
    input.write.event.eventPayloadJson,
    input.write.recordedAt,
    input.commandId,
  );

const commitFollowUpEvent = (
  write: FollowUpWrite,
  decoded: ReturnType<typeof decodeFollowUpEvent>,
): { readonly aggregateRevision: string; readonly eventCursor: string } => {
  const revision = readAggregateRevision(write.database, decoded.identity);
  if (revision !== write.event.expectedRevision) {
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The aggregate revision changed before the event was committed.",
      true,
    );
  }
  const aggregateRevision = advanceSignedSqliteInteger(revision);
  write.mutate();
  const result = insertFollowUpEvent({
    aggregateRevision,
    commandId: decoded.commandId,
    eventType: decoded.eventType,
    identity: decoded.identity,
    write,
  });
  updateRevision(write.database, decoded.identity, aggregateRevision);
  return {
    aggregateRevision: aggregateRevision.toString(),
    eventCursor: BigInt(result.lastInsertRowid).toString(),
  };
};

/**
 * A follow-up event commits on its own, or as a savepoint of the caller's
 * open transaction so a composite command stays atomic.
 */
const transactFollowUpEvent = (
  write: FollowUpWrite,
  decoded: ReturnType<typeof decodeFollowUpEvent>,
): { readonly aggregateRevision: string; readonly eventCursor: string } => {
  const nested = write.database.isTransaction;
  write.database.exec(nested ? "SAVEPOINT follow_up_event" : "BEGIN IMMEDIATE");
  try {
    const result = commitFollowUpEvent(write, decoded);
    write.database.exec(nested ? "RELEASE follow_up_event" : "COMMIT");
    return result;
  } catch (error) {
    write.database.exec(
      nested
        ? "ROLLBACK TO follow_up_event; RELEASE follow_up_event"
        : "ROLLBACK",
    );
    throw error;
  }
};

export const appendFollowUpEventWithMutation = (
  input: FollowUpWrite,
): { readonly aggregateRevision: string; readonly eventCursor: string } =>
  transactFollowUpEvent(input, decodeFollowUpEvent(input.event));

const validateEventPage = (input: {
  readonly afterCursor: string;
  readonly limit: number;
}): void => {
  const validCursor = /^(?:0|[1-9]\d*)$/u.test(input.afterCursor);
  const validLimit =
    Number.isSafeInteger(input.limit) &&
    input.limit >= 1 &&
    input.limit <= MAX_EVENT_PAGE_SIZE;
  if (!validCursor || !validLimit) {
    throw makeNodeRuntimeError(
      "storage_failed",
      "The event cursor or page limit is invalid.",
    );
  }
};

const toPersistedEvent = (row: typeof eventRowSchema.Type): PersistedEvent => ({
  aggregateId: row.aggregateId,
  aggregateSequence: row.aggregateSequence.toString(),
  aggregateType: row.aggregateType,
  commandId: row.commandId,
  cursor: row.cursor.toString(),
  eventType: row.eventType,
  payloadJson: row.payloadJson,
  recordedAt: row.recordedAt,
});

export const listEvents = (
  database: DatabaseSync,
  input: { readonly afterCursor: string; readonly limit: number },
): readonly PersistedEvent[] => {
  validateEventPage(input);
  const statement = statementWithBigInts(
    database,
    `SELECT global_sequence AS cursor, aggregate_type AS aggregateType,
      aggregate_id AS aggregateId, aggregate_sequence AS aggregateSequence,
      event_type AS eventType, payload_json AS payloadJson,
      recorded_at AS recordedAt, command_id AS commandId
     FROM domain_events WHERE global_sequence > ?
     ORDER BY global_sequence LIMIT ?`,
  );
  return statement
    .all(BigInt(input.afterCursor), input.limit)
    .map((row) => toPersistedEvent(decodeEventRow(row)));
};

const observationPageStatement = (database: DatabaseSync): StatementSync =>
  statementWithBigInts(
    database,
    `SELECT page.*,
       (SELECT MAX(global_sequence) FROM domain_events) AS headEventCursor,
       (SELECT MIN(global_sequence) FROM domain_events) AS oldestAvailableEventCursor
     FROM (SELECT 1) AS anchor LEFT JOIN (
       SELECT CAST(global_sequence AS TEXT) AS eventCursor,
         aggregate_type AS aggregateType, aggregate_id AS aggregateId,
         CAST(aggregate_sequence AS TEXT) AS aggregateRevision,
         event_type AS eventType, recorded_at AS recordedAt,
         'maia.node-observation/v1' AS schemaVersion
       FROM domain_events WHERE global_sequence > ?
       ORDER BY global_sequence LIMIT ?
     ) AS page ON 1
     ORDER BY CAST(page.eventCursor AS INTEGER)`,
  );

const validateObservationPageBounds = (
  afterCursor: string,
  row: Record<string, unknown> | undefined,
): void => {
  const bounds = decodeEventHeadRow({
    eventCursor: row?.headEventCursor,
    oldestAvailableEventCursor: row?.oldestAvailableEventCursor,
  });
  const cursor = BigInt(afterCursor);
  if (
    cursor > (bounds.eventCursor ?? 0n) ||
    cursor + 1n < (bounds.oldestAvailableEventCursor ?? 0n)
  ) {
    throw makeNodeRuntimeError(
      "storage_failed",
      "The retained observation journal no longer covers the cursor; resubscribe without a cursor.",
      true,
    );
  }
};

export const listObservationRecords = (
  database: DatabaseSync,
  input: { readonly afterCursor: string; readonly limit: number },
): readonly NodeApiObservationRecord[] => {
  validateEventPage(input);
  if (input.limit > MAX_NODE_API_OBSERVATION_BATCH_RECORDS) {
    throw makeNodeRuntimeError(
      "storage_failed",
      "The observation page limit is invalid.",
    );
  }
  // One statement fences the bounded page and its extrema at the same SQLite view.
  // The left join retains bounds even when there are no later records.
  const rows = observationPageStatement(database).all(
    BigInt(input.afterCursor),
    input.limit,
  );
  validateObservationPageBounds(input.afterCursor, rows[0]);
  return rows.flatMap(
    ({
      headEventCursor: _head,
      oldestAvailableEventCursor: _oldest,
      ...row
    }) =>
      row.eventCursor === null
        ? []
        : [nodeApiObservationRecordSchema.parse(row)],
  );
};

const aggregateEventStatement = (database: DatabaseSync): StatementSync =>
  statementWithBigInts(
    database,
    `SELECT global_sequence AS cursor, aggregate_type AS aggregateType,
      aggregate_id AS aggregateId, aggregate_sequence AS aggregateSequence,
      event_type AS eventType, payload_json AS payloadJson,
      recorded_at AS recordedAt, command_id AS commandId
     FROM domain_events
     WHERE aggregate_type = ? AND aggregate_id = ? AND aggregate_sequence > ?
     ORDER BY aggregate_sequence LIMIT ?`,
  );

export const listAggregateEvents = (
  database: DatabaseSync,
  input: AggregateEventPageInput,
): readonly PersistedEvent[] => {
  validateEventPage({
    afterCursor: input.afterAggregateSequence,
    limit: input.limit,
  });
  const parsedIdentity = decodeAggregateIdentity({
    aggregateId: input.aggregateId,
    aggregateType: input.aggregateType,
  });
  return aggregateEventStatement(database)
    .all(
      parsedIdentity.aggregateType,
      parsedIdentity.aggregateId,
      BigInt(input.afterAggregateSequence),
      input.limit,
    )
    .map((row) => toPersistedEvent(decodeEventRow(row)));
};

export const getAggregateRevision = (
  database: DatabaseSync,
  input: { readonly aggregateId: string; readonly aggregateType: string },
): string | undefined => {
  const parsedIdentity = decodeAggregateIdentity(input);
  const row = statementWithBigInts(
    database,
    `SELECT revision FROM aggregate_revisions
     WHERE aggregate_type = ? AND aggregate_id = ?`,
  ).get(parsedIdentity.aggregateType, parsedIdentity.aggregateId);
  return row === undefined
    ? undefined
    : decodeRevisionRow(row).revision.toString();
};

// Revisions and bounds must share one SQLite view, including across external
// writer commits. The anchor retains bounds for an empty identity list without
// opening or closing a caller-owned transaction.
const eventJournalSnapshotStatement = (database: DatabaseSync): StatementSync =>
  statementWithBigInts(
    database,
    `WITH requested AS (
       SELECT json_extract(value, '$.aggregateType') AS aggregateType,
         json_extract(value, '$.aggregateId') AS aggregateId, key AS ordinal
       FROM json_each(?)
     )
     SELECT requested.aggregateType, requested.aggregateId,
       COALESCE(revisions.revision, 0) AS revision,
       (SELECT MAX(global_sequence) FROM domain_events) AS eventCursor,
       (SELECT MIN(global_sequence) FROM domain_events) AS oldestAvailableEventCursor
     FROM (SELECT 1) AS anchor LEFT JOIN requested ON 1
     LEFT JOIN aggregate_revisions AS revisions
       ON revisions.aggregate_type = requested.aggregateType
       AND revisions.aggregate_id = requested.aggregateId
     ORDER BY requested.ordinal`,
  );

export const readEventJournalSnapshot = (
  database: DatabaseSync,
  identities: readonly AggregateIdentity[],
): EventJournalSnapshot => {
  const requested = identities.map((identity) =>
    decodeAggregateIdentity(identity),
  );
  const rows = eventJournalSnapshotStatement(database).all(
    JSON.stringify(requested),
  );
  const row = decodeEventHeadRow(rows[0]);
  return {
    aggregates: rows.flatMap((aggregate) =>
      aggregate.aggregateId === null
        ? []
        : [
            {
              ...decodeAggregateIdentity(aggregate),
              revision: decodeRevisionRow(aggregate).revision.toString(),
            },
          ],
    ),
    eventCursor: (row.eventCursor ?? 0n).toString(),
    oldestAvailableEventCursor: (
      row.oldestAvailableEventCursor ?? 0n
    ).toString(),
  };
};
