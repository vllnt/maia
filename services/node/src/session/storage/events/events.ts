import { Buffer } from "node:buffer";
import type { DatabaseSync } from "node:sqlite";

import {
  SESSION_EVENT_SCHEMA_VERSION,
  type SessionEvent,
  sessionEventSchema,
  type SessionEventsListParameters,
  sessionEventsListParametersSchema,
  type SessionEventsListResult,
  sessionEventsListResultSchema,
} from "@maiaos/protocol";

import {
  listAggregateEventsPage,
  type PersistedEvent,
} from "../../../events/index.js";
import {
  makeNodeRuntimeError,
  NodeRuntimeError,
} from "../../../runtime/errors/index.js";
import { getAggregateRevision } from "../../../storage/journal/index.js";
import {
  requirePersistedSessionIdentity,
  type StoredSession,
} from "../projection/index.js";
import { readSession, SESSION_AGGREGATE_TYPE } from "../record/index.js";

const MAX_EVENT_PAGE_BYTES = 256 * 1024;
/** Every Session event type the protocol defines: a type missing or extra fails the type check. */
const SESSION_EVENT_TYPES: Readonly<Record<SessionEvent["eventType"], true>> = {
  "session.archived": true,
  "session.created": true,
  "session.executor.switched": true,
  "session.pinned": true,
  "session.renamed": true,
  "session.resume.requested": true,
  "session.runtime.failed": true,
  "session.runtime.recovery.requested": true,
  "session.runtime.recovery.updated": true,
  "session.runtime.resumed": true,
  "session.runtime.started": true,
  "session.settings.changed": true,
  "session.start.requested": true,
  "session.stopped": true,
  "session.tools.changed": true,
  "session.unarchived": true,
  "session.usage-limit.changed": true,
  "session.worktree.removed": true,
  "turn.compacted": true,
  "turn.completed": true,
  "turn.dispatching": true,
  "turn.failed": true,
  "turn.interrupted": true,
  "turn.queued": true,
  "turn.started": true,
  "turn.steered": true,
};

const parsePersistedEventPayload = (
  event: PersistedEvent,
): Readonly<Record<string, unknown>> => {
  const payload: unknown = JSON.parse(event.payloadJson);
  if (
    typeof payload === "object" &&
    payload !== null &&
    !Array.isArray(payload)
  ) {
    return payload as Readonly<Record<string, unknown>>;
  }
  throw makeNodeRuntimeError(
    "storage_corrupt",
    "The persisted session event payload is invalid.",
  );
};

const publicEventPayload = (
  event: PersistedEvent,
): Readonly<Record<string, unknown>> => {
  const record = parsePersistedEventPayload(event);
  const runtime = record.runtime;
  const profile = record.profile ?? (runtime === "codex" ? "codex" : undefined);
  if (typeof runtime !== "string" || typeof profile !== "string") {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The persisted session event runtime identity is missing.",
    );
  }
  requirePersistedSessionIdentity({ profile, runtime });
  const { profile: _profile, runtime: _runtime, ...payload } = record;
  return payload;
};

const hadExecutorBinding = (
  database: DatabaseSync,
  sessionId: string,
  executor: { readonly connectionId: string; readonly kind: string },
): boolean =>
  database
    .prepare(
      `SELECT 1 FROM session_executor_bindings
       WHERE session_id = ? AND connection_id = ? AND executor = ?
       LIMIT 1`,
    )
    .get(sessionId, executor.connectionId, executor.kind) !== undefined;

const requireMatchingCreatedEvent = (
  database: DatabaseSync,
  event: SessionEvent,
  session: StoredSession,
): void => {
  if (event.eventType !== "session.created") return;
  const executor = event.payload.executor;
  const executorMatches =
    executor === undefined ||
    (executor.connectionId === session.executor?.connectionId &&
      executor.kind === session.executor.kind) ||
    hadExecutorBinding(database, session.id, executor);
  if (
    event.payload.projectId === session.projectId &&
    event.payload.workspaceId === session.workspaceId &&
    event.payload.workspaceRevision === session.workspaceRevision &&
    executorMatches
  ) {
    return;
  }
  throw makeNodeRuntimeError(
    "storage_corrupt",
    "The persisted session event does not match its session.",
  );
};

const decodeSessionEvent = (
  database: DatabaseSync,
  event: PersistedEvent,
  session: StoredSession,
): SessionEvent => {
  if (event.commandId === undefined) {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The persisted session event has no command.",
    );
  }
  const decoded = sessionEventSchema.parse({
    commandId: event.commandId,
    eventType: event.eventType,
    globalCursor: event.cursor,
    payload: publicEventPayload(event),
    recordedAt: event.recordedAt,
    schemaVersion: SESSION_EVENT_SCHEMA_VERSION,
    sessionCursor: event.aggregateSequence,
    sessionId: event.aggregateId,
  });
  requireMatchingCreatedEvent(database, decoded, session);
  return decoded;
};

const sessionEventFromPersisted = (
  database: DatabaseSync,
  event: PersistedEvent,
  session: StoredSession,
): SessionEvent => {
  try {
    if (!Object.hasOwn(SESSION_EVENT_TYPES, event.eventType)) {
      throw makeNodeRuntimeError(
        "storage_corrupt",
        "The persisted session event type is unsupported.",
      );
    }
    return decodeSessionEvent(database, event, session);
  } catch (error) {
    if (error instanceof NodeRuntimeError) throw error;
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The persisted session event is invalid.",
    );
  }
};

const requireSessionHead = (
  database: DatabaseSync,
  sessionId: string,
): string => {
  const revision = getAggregateRevision(database, {
    aggregateId: sessionId,
    aggregateType: SESSION_AGGREGATE_TYPE,
  });
  if (revision !== undefined) return revision;
  throw makeNodeRuntimeError(
    "storage_corrupt",
    "The session aggregate revision is missing.",
  );
};

const makeEventPage = (input: {
  readonly database: DatabaseSync;
  readonly headSessionCursor: string;
  readonly limit: number;
  readonly oldestRetainedCursor?: string;
  readonly rows: readonly PersistedEvent[];
  readonly session: StoredSession;
  readonly sessionId: string;
}): SessionEventsListResult => {
  const visible = input.rows.slice(0, input.limit);
  const last = visible.at(-1);
  return sessionEventsListResultSchema.parse({
    headSessionCursor: input.headSessionCursor,
    items: visible.map((event) =>
      sessionEventFromPersisted(input.database, event, input.session),
    ),
    method: "session.events.list",
    ...(input.rows.length > input.limit && last !== undefined
      ? { nextSessionCursor: last.aggregateSequence }
      : {}),
    ...(input.oldestRetainedCursor === undefined
      ? {}
      : { oldestRetainedCursor: input.oldestRetainedCursor }),
    sessionId: input.sessionId,
  });
};

const enforceEventPageBytes = (result: SessionEventsListResult): void => {
  if (
    Buffer.byteLength(JSON.stringify(result), "utf8") > MAX_EVENT_PAGE_BYTES
  ) {
    throw makeNodeRuntimeError(
      "storage_failed",
      "The session event page exceeds its encoded byte limit.",
    );
  }
};

export const listSessionEvents = (
  database: DatabaseSync,
  rawParameters: SessionEventsListParameters,
): SessionEventsListResult => {
  const parameters = sessionEventsListParametersSchema.parse(rawParameters);
  const session = readSession(database, parameters.sessionId);
  const headSessionCursor = requireSessionHead(database, parameters.sessionId);
  if (BigInt(parameters.afterSessionCursor) > BigInt(headSessionCursor))
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The session event cursor is ahead of the durable session head.",
    );
  const { oldest, rows } = listAggregateEventsPage(database, {
    afterAggregateSequence: parameters.afterSessionCursor,
    aggregateId: parameters.sessionId,
    aggregateType: SESSION_AGGREGATE_TYPE,
    limit: parameters.limit + 1,
  });
  const result = makeEventPage({
    database,
    headSessionCursor,
    limit: parameters.limit,
    oldestRetainedCursor: oldest,
    rows,
    session,
    sessionId: parameters.sessionId,
  });
  enforceEventPageBytes(result);
  return result;
};
