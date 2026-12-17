import { Buffer } from "node:buffer";
import { randomUUID } from "node:crypto";
import type { DatabaseSync, StatementSync } from "node:sqlite";

import { Schema } from "effect";

import {
  appendEvent,
  decodeAggregateIdentity,
  identifierSchema,
} from "../../events/index.js";
import { makeNodeRuntimeError } from "../../runtime/errors/index.js";
import {
  discardBeforeCommit,
  noteFollowUpCommand,
  noteTransactionCommand,
  runBeforeCommit,
} from "../transaction/index.js";

import { advanceSignedSqliteInteger } from "./sqlite-integer.js";

/** The most bytes a command's request, result or event JSON may hold. */
export const MAX_JSON_BYTES = 64 * 1024;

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
  /** The bot whose proposal the actor confirmed (B4). */
  readonly proposedBy?: string;
  readonly receiptId: string;
  readonly resultJson: string;
  readonly targetId: string;
  readonly targetType: string;
};

export type PersistedFollowUpEvent = {
  readonly aggregateId: string;
  readonly aggregateType: string;
  readonly commandId: string;
  readonly eventPayloadJson: string;
  readonly eventType: string;
  readonly expectedRevision: bigint;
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
      aggregate_revision AS aggregateRevision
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

/**
 * Names the bot whose proposal a person confirmed on a receipt the person's
 * command made (B4). A receipt names one proposer, once.
 */
export const markReceiptProposedBy = (
  database: DatabaseSync,
  receiptId: string,
  principalId: string,
): void => {
  const { changes } = database
    .prepare(
      "UPDATE command_receipts SET proposed_by = ? WHERE receipt_id = ? AND proposed_by IS NULL",
    )
    .run(principalId, receiptId);
  if (changes !== 1)
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The receipt names a proposer already or does not exist.",
    );
};

/**
 * The receipt with the bot it names as proposer, when it names one (B4). The
 * other receipt reads leave the column out, so they run on any schema.
 */
export const withProposer = (
  database: DatabaseSync,
  persisted: PersistedCommandResult,
): PersistedCommandResult => {
  const row = database
    .prepare(
      "SELECT proposed_by AS proposedBy FROM command_receipts WHERE receipt_id = ?",
    )
    .get(persisted.receiptId);
  return typeof row?.proposedBy === "string"
    ? { ...persisted, proposedBy: row.proposedBy }
    : persisted;
};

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
  noteTransactionCommand(write.database, write.input.commandId);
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

const insertEvent = (write: JournalWrite, aggregateRevision: bigint): bigint =>
  appendEvent(write.database, {
    aggregateId: write.input.aggregateId,
    aggregateSequence: aggregateRevision,
    aggregateType: write.input.aggregateType,
    commandId: write.input.commandId,
    kind: write.input.eventType,
    payloadJson: write.input.eventPayloadJson,
    recordedAt: write.recordedAt,
    version: 1,
  }).sequence;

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
  position: {
    readonly aggregateRevision: bigint;
    readonly eventCursor: bigint;
  },
): void => {
  database
    .prepare(
      `UPDATE command_receipts SET event_cursor = ?, aggregate_revision = ?
       WHERE command_id = ?`,
    )
    .run(position.eventCursor, position.aggregateRevision, commandId);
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
  updateReceiptCursor(write.database, write.input.commandId, {
    aggregateRevision,
    eventCursor,
  });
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
/** Opens a write transaction with no command or mark left from an earlier one. */
const beginWrite = (database: DatabaseSync): void => {
  database.exec("BEGIN IMMEDIATE");
  discardBeforeCommit(database);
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
  beginWrite(write.database);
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
    runBeforeCommit(write.database);
    write.database.exec("COMMIT");
    return result;
  } catch (error) {
    discardBeforeCommit(write.database);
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
  updateReceiptCursor(write.database, write.input.commandId, {
    aggregateRevision,
    eventCursor,
  });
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
  beginWrite(write.database);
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
    runBeforeCommit(write.database);
    write.database.exec("COMMIT");
    return result;
  } catch (error) {
    discardBeforeCommit(write.database);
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
  updateReceiptCursor(write.database, parsed.commandId, {
    aggregateRevision: source.aggregateRevision,
    eventCursor: source.eventCursor,
  });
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
  beginWrite(write.database);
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
    runBeforeCommit(write.database);
    write.database.exec("COMMIT");
    return result;
  } catch (error) {
    discardBeforeCommit(write.database);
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
  appendEvent(input.write.database, {
    aggregateId: input.identity.aggregateId,
    aggregateSequence: input.aggregateRevision,
    aggregateType: input.identity.aggregateType,
    commandId: input.commandId,
    kind: input.eventType,
    payloadJson: input.write.event.eventPayloadJson,
    recordedAt: input.write.recordedAt,
    version: 1,
  });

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
  noteFollowUpCommand(write.database, decoded.commandId);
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
    eventCursor: result.sequence.toString(),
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
  if (!nested) discardBeforeCommit(write.database);
  try {
    const result = commitFollowUpEvent(write, decoded);
    if (!nested) runBeforeCommit(write.database);
    write.database.exec(nested ? "RELEASE follow_up_event" : "COMMIT");
    return result;
  } catch (error) {
    if (!nested) discardBeforeCommit(write.database);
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

type DerivedEvent = {
  readonly aggregateId: string;
  readonly aggregateType: string;
  /** The command that caused the event; its receipt has to exist already. */
  readonly commandId?: string;
  readonly kind: string;
  readonly payloadJson: string;
  readonly recordedAt: string;
  /** The kind's registered payload version; 1 unless the kind registers another. */
  readonly version?: number;
};

/**
 * Appends an event on a subject that no command owns, in the caller's open
 * transaction, and moves the subject's revision to the event's sequence. The
 * next sequence is the subject's revision plus one.
 */
export const appendDerivedEvent = (
  database: DatabaseSync,
  event: DerivedEvent,
): bigint => {
  const identity = decodeAggregateIdentity({
    aggregateId: event.aggregateId,
    aggregateType: event.aggregateType,
  });
  const sequence = advanceSignedSqliteInteger(
    readAggregateRevision(database, identity),
  );
  appendEvent(database, {
    ...identity,
    aggregateSequence: sequence,
    ...(event.commandId === undefined ? {} : { commandId: event.commandId }),
    kind: event.kind,
    payloadJson: event.payloadJson,
    recordedAt: event.recordedAt,
    version: event.version ?? 1,
  });
  updateRevision(database, identity, sequence);
  return sequence;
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
