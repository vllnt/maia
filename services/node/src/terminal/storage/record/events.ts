import { Buffer } from "node:buffer";
import type { DatabaseSync } from "node:sqlite";

import {
  MAX_TERMINAL_RESPONSE_BYTES,
  TERMINAL_EVENT_SCHEMA_VERSION,
  type TerminalEvent,
  terminalEventSchema,
  type TerminalEventsListParameters,
  terminalEventsListParametersSchema,
  type TerminalEventsListResult,
  terminalEventsListResultSchema,
} from "@maiaos/protocol";
import { Schema } from "effect";

import {
  listAggregateEventsPage,
  type PersistedEvent,
} from "../../../events/index.js";
import {
  makeNodeRuntimeError,
  NodeRuntimeError,
} from "../../../runtime/errors/index.js";
import { getAggregateRevision } from "../../../storage/journal/index.js";
import { storedRowDecoder } from "../../../storage/schema/index.js";

import {
  readTerminal,
  TERMINAL_AGGREGATE_TYPE,
  type UnavailableTerminal,
} from "./record.js";

const MAX_EVENT_PAGE_BYTES = MAX_TERMINAL_RESPONSE_BYTES;

const requireEventMatchesTerminal = (
  event: Extract<
    TerminalEvent,
    { readonly eventType: "terminal.create.rejected" }
  >,
  terminal: UnavailableTerminal,
): void => {
  if (
    event.terminalId === terminal.id &&
    event.payload.code === terminal.unavailability.code &&
    event.payload.platform === terminal.unavailability.platform &&
    event.payload.projectId === terminal.projectId &&
    event.payload.workspaceId === terminal.workspaceId &&
    event.payload.workspaceRevision === terminal.workspaceRevision
  ) {
    return;
  }
  throw makeNodeRuntimeError(
    "storage_corrupt",
    "The persisted terminal event does not match its terminal record.",
  );
};

const requireSupportedEventType = (event: PersistedEvent): void => {
  if (event.eventType === "terminal.create.rejected") return;
  throw makeNodeRuntimeError(
    "storage_corrupt",
    "The persisted terminal event type is unsupported.",
  );
};

const decodePersistedTerminalEvent = (
  event: PersistedEvent,
  terminal: UnavailableTerminal,
): TerminalEvent => {
  if (event.commandId === undefined) {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The persisted terminal event has no command.",
    );
  }
  requireSupportedEventType(event);
  const decoded = terminalEventSchema.parse({
    commandId: event.commandId,
    eventType: event.eventType,
    globalCursor: event.cursor,
    payload: JSON.parse(event.payloadJson),
    recordedAt: event.recordedAt,
    schemaVersion: TERMINAL_EVENT_SCHEMA_VERSION,
    terminalCursor: event.aggregateSequence,
    terminalId: event.aggregateId,
  });
  if (
    !("eventType" in decoded) ||
    decoded.eventType !== "terminal.create.rejected"
  ) {
    throw new TypeError("The legacy Terminal event decoded as a live event.");
  }
  requireEventMatchesTerminal(decoded, terminal);
  return decoded;
};

const terminalEventFromPersisted = (
  event: PersistedEvent,
  terminal: UnavailableTerminal,
): TerminalEvent => {
  try {
    return decodePersistedTerminalEvent(event, terminal);
  } catch (error) {
    if (error instanceof NodeRuntimeError) throw error;
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The persisted terminal event is invalid.",
    );
  }
};

const readTerminalEventHead = (
  database: DatabaseSync,
  terminalId: string,
): string => {
  const head = getAggregateRevision(database, {
    aggregateId: terminalId,
    aggregateType: TERMINAL_AGGREGATE_TYPE,
  });
  if (head !== undefined) return head;
  throw makeNodeRuntimeError(
    "storage_corrupt",
    "The terminal aggregate revision is missing.",
  );
};

const requireValidCursor = (after: string, head: string): void => {
  if (BigInt(after) <= BigInt(head)) return;
  throw makeNodeRuntimeError(
    "storage_conflict",
    "The terminal event cursor is ahead of the durable terminal head.",
  );
};

const enforceEventPageBytes = (result: TerminalEventsListResult): void => {
  if (
    Buffer.byteLength(JSON.stringify(result), "utf8") <= MAX_EVENT_PAGE_BYTES
  ) {
    return;
  }
  throw makeNodeRuntimeError(
    "storage_failed",
    "The terminal event page exceeds its encoded byte limit.",
  );
};

/** Output is never stored, so no durable event carries it (D-175). */
const liveEventRowSchema = Schema.Struct({
  cursor: Schema.String,
  eventType: Schema.Literals([
    "cleanup",
    "controller-revoked",
    "exit",
    "gap",
    "lifecycle-transition",
  ]),
  generation: Schema.Number,
  metadataJson: Schema.String,
  recordedAt: Schema.String,
});
const decodeLiveEventRow = storedRowDecoder(liveEventRowSchema, {
  key: "terminal_id, event_cursor",
  table: "terminal_live_events",
});

type LiveEventRow = typeof liveEventRowSchema.Type;

const readLiveEventRows = (
  database: DatabaseSync,
  parameters: TerminalEventsListParameters,
): readonly LiveEventRow[] =>
  database
    .prepare(
      `SELECT CAST(event_cursor AS TEXT) AS cursor, generation,
        event_type AS eventType, metadata_json AS metadataJson,
        recorded_at AS recordedAt
       FROM terminal_live_events
       WHERE terminal_id = ? AND event_cursor > ?
       ORDER BY event_cursor LIMIT ?`,
    )
    .all(
      parameters.terminalId,
      BigInt(parameters.afterTerminalCursor),
      parameters.limit + 1,
    )
    .map((row) => decodeLiveEventRow(row));

const projectLiveEvent = (
  row: LiveEventRow,
  terminal: Exclude<ReturnType<typeof readTerminal>, { state: "unavailable" }>,
) =>
  terminalEventSchema.parse({
    ...(JSON.parse(row.metadataJson) as Record<string, unknown>),
    capability: terminal.capability,
    cursor: row.cursor,
    recordedAt: row.recordedAt,
    schemaVersion: "maia.terminal-observer-event/v1alpha1",
    terminalGeneration: row.generation,
    terminalId: terminal.id,
    type: row.eventType,
  });

const listLiveTerminalEvents = (
  database: DatabaseSync,
  parameters: TerminalEventsListParameters,
  terminal: Exclude<ReturnType<typeof readTerminal>, { state: "unavailable" }>,
): TerminalEventsListResult => {
  requireValidCursor(parameters.afterTerminalCursor, terminal.eventHead);
  const rows = readLiveEventRows(database, parameters);
  const visible = rows.slice(0, parameters.limit);
  const last = visible.at(-1);
  const result = terminalEventsListResultSchema.parse({
    headTerminalCursor: terminal.eventHead,
    items: visible.map((row) => projectLiveEvent(row, terminal)),
    method: "terminal.events.list",
    ...(rows.length > parameters.limit && last !== undefined
      ? { nextTerminalCursor: last.cursor }
      : {}),
    terminalId: parameters.terminalId,
  });
  enforceEventPageBytes(result);
  return result;
};

const listUnavailableTerminalEvents = (
  database: DatabaseSync,
  parameters: TerminalEventsListParameters,
  terminal: UnavailableTerminal,
): TerminalEventsListResult => {
  const headTerminalCursor = readTerminalEventHead(database, terminal.id);
  requireValidCursor(parameters.afterTerminalCursor, headTerminalCursor);
  const { oldest, rows } = listAggregateEventsPage(database, {
    afterAggregateSequence: parameters.afterTerminalCursor,
    aggregateId: terminal.id,
    aggregateType: TERMINAL_AGGREGATE_TYPE,
    limit: parameters.limit + 1,
  });
  const visible = rows.slice(0, parameters.limit);
  const last = visible.at(-1);
  const result = terminalEventsListResultSchema.parse({
    headTerminalCursor,
    items: visible.map((event) => terminalEventFromPersisted(event, terminal)),
    method: "terminal.events.list",
    ...(rows.length > parameters.limit && last !== undefined
      ? { nextTerminalCursor: last.aggregateSequence }
      : {}),
    ...(oldest === undefined ? {} : { oldestRetainedCursor: oldest }),
    terminalId: terminal.id,
  });
  enforceEventPageBytes(result);
  return result;
};

export const listTerminalEvents = (
  database: DatabaseSync,
  rawParameters: TerminalEventsListParameters,
): TerminalEventsListResult => {
  const parameters = terminalEventsListParametersSchema.parse(rawParameters);
  const terminal = readTerminal(database, parameters.terminalId);
  if (terminal.state !== "unavailable") {
    return listLiveTerminalEvents(database, parameters, terminal);
  }
  return listUnavailableTerminalEvents(database, parameters, terminal);
};
