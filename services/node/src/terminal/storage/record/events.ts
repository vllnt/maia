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

import {
  makeNodeRuntimeError,
  NodeRuntimeError,
} from "../../../runtime/errors/index.js";
import {
  getAggregateRevision,
  listAggregateEvents,
  type PersistedEvent,
} from "../../../storage/journal/index.js";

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

type LiveEventRow = {
  readonly content: null | Uint8Array;
  readonly cursor: string;
  readonly eventType:
    | "cleanup"
    | "controller-revoked"
    | "exit"
    | "gap"
    | "lifecycle-transition"
    | "output";
  readonly generation: number;
  readonly metadataJson: string;
  readonly recordedAt: string;
};

const readLiveEventRows = (
  database: DatabaseSync,
  parameters: TerminalEventsListParameters,
): readonly LiveEventRow[] =>
  database
    .prepare(
      `SELECT CAST(event.event_cursor AS TEXT) AS cursor, event.generation,
        event.event_type AS eventType, event.metadata_json AS metadataJson,
        event.recorded_at AS recordedAt, chunk.content
       FROM terminal_live_events event
       LEFT JOIN terminal_live_chunks chunk
         ON chunk.terminal_id = event.terminal_id
        AND chunk.chunk_cursor = event.chunk_cursor
        AND chunk.generation = event.generation
       WHERE event.terminal_id = ? AND event.event_cursor > ?
       ORDER BY event.event_cursor LIMIT ?`,
    )
    .all(
      parameters.terminalId,
      BigInt(parameters.afterTerminalCursor),
      parameters.limit + 1,
    ) as unknown as readonly LiveEventRow[];

const liveEventContent = (row: LiveEventRow): Record<string, unknown> => {
  const metadata = JSON.parse(row.metadataJson) as Record<string, unknown>;
  if (row.eventType !== "output") return metadata;
  if (row.content === null) {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The durable Terminal output event lost its referenced chunk.",
    );
  }
  return { bytesBase64: Buffer.from(row.content).toString("base64") };
};

const projectLiveEvent = (
  row: LiveEventRow,
  terminal: Exclude<ReturnType<typeof readTerminal>, { state: "unavailable" }>,
) =>
  terminalEventSchema.parse({
    ...liveEventContent(row),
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
  const rows = listAggregateEvents(database, {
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
