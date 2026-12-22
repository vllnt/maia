import type { DatabaseSync, StatementSync } from "node:sqlite";

import { eventEnvelopeSchema, findEventKind } from "@maiaos/protocol";
import { Schema } from "effect";

import { makeNodeRuntimeError } from "../runtime/errors/index.js";

import {
  decodeEventId,
  encodeEventId,
  type EventIdState,
  nextEventIdState,
} from "./cursor/index.js";

export type AppendEventInput = {
  readonly aggregateId: string;
  /** The subject's new revision, which the append returns. */
  readonly aggregateSequence: bigint;
  readonly aggregateType: string;
  readonly commandId?: string;
  readonly kind: string;
  readonly payloadJson: string;
  readonly recordedAt: string;
  /** The payload version; it must be the one the registry names for the kind. */
  readonly version: number;
};

export type AppendedEvent = {
  readonly id: string;
  /** The subject's revision after this event. */
  readonly revision: bigint;
  readonly sequence: bigint;
};

/** What a connection remembers: its compiled insert and the newest ID it saw. */
type Connection = {
  readonly database: DatabaseSync;
  readonly dataVersion: StatementSync;
  insert?: StatementSync;
  seenVersion?: number;
  state?: EventIdState;
  /** `writing` is true while `appendEvent` runs its insert; the journal guard reads it. */
  readonly writer: { writing: boolean };
};

const connections = new WeakMap<DatabaseSync, Connection>();
const decodeJson = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Unknown),
);

const GUARD_FUNCTION = "maia_journal_writer";
const GUARD_TRIGGER = "maia_journal_guard";

/** A raw insert into the journal aborts; the trigger asks the function whether an append is running. */
const installGuard = (
  database: DatabaseSync,
  writer: { readonly writing: boolean },
): void => {
  database.function(
    GUARD_FUNCTION,
    { deterministic: false, directOnly: false, varargs: false },
    () => (writer.writing ? 1 : 0),
  );
  database.exec(
    `CREATE TEMP TRIGGER IF NOT EXISTS ${GUARD_TRIGGER}
     BEFORE INSERT ON main.domain_events
     WHEN ${GUARD_FUNCTION}() = 0
     BEGIN SELECT RAISE(ABORT, 'the journal accepts events.append writes alone'); END`,
  );
};

/** Prepared on first use: a guarded connection may open before the journal schema is current. */
const insertOf = (connection: Connection): StatementSync => {
  if (connection.insert !== undefined) return connection.insert;
  // Native row IDs must be bigint before conversion; Number loses cursor bits.
  const insert = connection.database.prepare(
    `INSERT INTO domain_events(
        event_id, source, event_type, schema_version, ts_ms, recorded_at,
        aggregate_type, aggregate_id, aggregate_sequence, command_id, payload_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULLIF(?, ''), ?)`,
  );
  insert.setReadBigInts(true);
  connection.insert = insert;
  return insert;
};

const connectionOf = (database: DatabaseSync): Connection => {
  const known = connections.get(database);
  if (known !== undefined) return known;
  const writer = { writing: false };
  installGuard(database, writer);
  const created: Connection = {
    database,
    dataVersion: database.prepare("PRAGMA data_version"),
    seenVersion: undefined,
    state: undefined,
    writer,
  };
  connections.set(database, created);
  return created;
};

const newest = (
  left: EventIdState | undefined,
  right: EventIdState | undefined,
): EventIdState | undefined => {
  if (left === undefined || right === undefined) return left ?? right;
  return left.milliseconds > right.milliseconds ||
    (left.milliseconds === right.milliseconds && left.random >= right.random)
    ? left
    : right;
};

const readState = (
  row: Record<string, unknown> | undefined,
): EventIdState | undefined => {
  const { id } = row ?? {};
  return typeof id === "string" ? decodeEventId(id) : undefined;
};

/** The newest ID the journal has issued: the larger of the newest row and the stored last ID. */
const durableState = (database: DatabaseSync): EventIdState | undefined =>
  newest(
    readState(
      database
        .prepare("SELECT last_event_id AS id FROM event_journal_meta")
        .get(),
    ),
    readState(
      database.prepare("SELECT max(event_id) AS id FROM domain_events").get(),
    ),
  );

/**
 * The next ID. Another connection that committed since this one last looked
 * (`data_version` moved) may have issued IDs, so the journal supplies the state
 * again; otherwise the remembered state is current.
 */
const issueEventId = (
  database: DatabaseSync,
  connection: Connection,
  milliseconds: number,
): string => {
  const version = Object.values(connection.dataVersion.get() ?? {})[0];
  if (connection.seenVersion !== version || connection.state === undefined) {
    connection.state = durableState(database);
    connection.seenVersion = typeof version === "number" ? version : undefined;
  }
  const next = nextEventIdState(connection.state, BigInt(milliseconds));
  connection.state = next;
  return encodeEventId(next);
};

const reject = (message: string): never => {
  throw makeNodeRuntimeError("storage_failed", message);
};

/** The payload as parsed JSON; text that is not JSON fails the append. */
const decodePayload = (payloadJson: string): unknown => {
  try {
    return decodeJson(payloadJson);
  } catch {
    return reject("The event payload is not valid JSON.");
  }
};

/** The protocol envelope that validates an append. */
const envelopeOf = (
  input: AppendEventInput,
  id: string,
  source: string,
): unknown => ({
  ...(input.commandId === undefined ? {} : { command: input.commandId }),
  id,
  kind: input.kind,
  node: "node",
  payload: decodePayload(input.payloadJson),
  schemaVersion: "maia.event.v2",
  seq: "1",
  source: source,
  subject: {
    id: input.aggregateId,
    seq: input.aggregateSequence.toString(),
    type: input.aggregateType,
  },
  ts: input.recordedAt,
  v: input.version,
});

/** The checked envelope fields of an append; the payload is the validated copy. */
const validated = (input: AppendEventInput, id: string) => {
  const registration = findEventKind(input.kind);
  if (registration === undefined) {
    return reject(`The event kind ${input.kind} has no registration.`);
  }
  if (input.version !== registration.version) {
    return reject(
      `The ${input.kind} event has no registered version ${String(input.version)}.`,
    );
  }
  const parsed = eventEnvelopeSchema.safeParse(
    envelopeOf(input, id, registration.source),
  );
  if (!parsed.success) {
    return reject(`The ${input.kind} event is not a valid event.`);
  }
  if (
    registration.payloadSchema?.safeParse(parsed.data.payload).success === false
  ) {
    return reject(`The ${input.kind} event payload does not match its schema.`);
  }
  const payloadJson = JSON.stringify(parsed.data.payload);
  if (Buffer.byteLength(payloadJson) > registration.maxPayloadBytes) {
    return reject(`The ${input.kind} event payload is over its size cap.`);
  }
  return { id, payloadJson, source: registration.source };
};

type Checked = {
  readonly id: string;
  readonly payloadJson: string;
  readonly source: string;
};

/** The guarded insert; the flag drops again even when the insert throws. */
const insertRow = (
  connection: Connection,
  input: AppendEventInput,
  checked: Checked,
) => {
  connection.writer.writing = true;
  try {
    return insertOf(connection).run(
      checked.id,
      checked.source,
      input.kind,
      input.version,
      Date.parse(input.recordedAt),
      input.recordedAt,
      input.aggregateType,
      input.aggregateId,
      input.aggregateSequence,
      input.commandId ?? "",
      checked.payloadJson,
    );
  } finally {
    connection.writer.writing = false;
  }
};

/**
 * Appends one event to the journal, in the caller's transaction. The kind and
 * version need a registration, and the time and payload must decode as the
 * protocol's event envelope (a plain JSON object); the stored payload is the
 * decoded copy. Any failure leaves the journal untouched. This is the journal's
 * sole writer. Triggers keep the row and byte counters in `event_journal_meta`
 * equal to the journal, so an append also updates that one row. A kind with a payload schema in its registration must also match it.
 */
export const appendEvent = (
  database: DatabaseSync,
  input: AppendEventInput,
): AppendedEvent => {
  const connection = connectionOf(database);
  const timestamp = Date.parse(input.recordedAt);
  const id = issueEventId(database, connection, Math.max(0, timestamp || 0));
  const checked = validated(input, id);
  const result = insertRow(connection, input, checked);
  return {
    id,
    revision: input.aggregateSequence,
    sequence: BigInt(result.lastInsertRowid),
  };
};

/**
 * Arms the journal guard on a connection: a raw insert into `domain_events`
 * aborts there, so `appendEvent` stays the sole writer. Updates and deletes
 * stay with the pruner's own baseline.
 */
export const guardJournal = (database: DatabaseSync): void => {
  connectionOf(database);
};
