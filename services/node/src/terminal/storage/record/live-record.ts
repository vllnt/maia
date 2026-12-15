import type { DatabaseSync } from "node:sqlite";

import {
  LIVE_TERMINAL_SCHEMA_VERSION,
  type LiveTerminalExecutionCapability,
  liveTerminalExecutionCapabilitySchema,
  type LiveTerminalSession,
  liveTerminalSessionSchema,
} from "@maiaos/protocol";
import { Option, Schema } from "effect";

import { makeNodeRuntimeError } from "../../../runtime/errors/index.js";

/**
 * A person's Terminal tier on this host. The process host tracks its known
 * members by descendant snapshots on macOS and by the tree's cgroup on Linux.
 */
export const LIVE_TERMINAL_EXECUTION_CAPABILITY: LiveTerminalExecutionCapability =
  liveTerminalExecutionCapabilitySchema.parse({
    assumption:
      "cooperative_unsandboxed_local_user_code_may_include_automation",
    hardContainment: false,
    limits: {
      cpuTime: "unavailable",
      memory: "unavailable",
      processCount: "unavailable",
      survivorCleanup: "unavailable",
      wallTime: "cooperative",
    },
    measurementSources: {
      host: "process_host",
      knownMembers:
        process.platform === "linux"
          ? "linux_cgroup"
          : "darwin_descendant_snapshot",
    },
    releaseQualified: false,
    revocationPolicyRevision: "adr-009-local-user-interactive-terminal/v1",
    sourceCandidate: true,
    tier: "local_user_interactive_terminal",
  });

const liveSessionRowSchema = Schema.Struct({
  cleanupFailure: Schema.NullOr(Schema.String),
  cleanupReason: Schema.NullOr(Schema.String),
  cleanupState: Schema.String,
  columns: Schema.Number,
  createdAt: Schema.String,
  deletedAt: Schema.NullOr(Schema.String),
  eventHead: Schema.String,
  exitCode: Schema.NullOr(Schema.String),
  exitObservedAt: Schema.NullOr(Schema.String),
  exitSignal: Schema.NullOr(Schema.String),
  generation: Schema.Number,
  id: Schema.String,
  mutationHead: Schema.String,
  projectId: Schema.String,
  revision: Schema.String,
  rows: Schema.Number,
  state: Schema.String,
  updatedAt: Schema.String,
  workspaceId: Schema.String,
  workspaceRevision: Schema.String,
});

type LiveSessionRow = typeof liveSessionRowSchema.Type;
const decodeLiveSessionRow = Schema.decodeUnknownSync(liveSessionRowSchema);

const liveSessionSelect = `SELECT session.terminal_id AS id,
  session.generation, session.state, session.cleanup_state AS cleanupState,
  session.cleanup_reason AS cleanupReason,
  session.cleanup_failure AS cleanupFailure,
  CAST(session.revision AS TEXT) AS revision,
  CAST(session.event_head AS TEXT) AS eventHead,
  CAST(session.mutation_head AS TEXT) AS mutationHead,
  session.columns, session.rows,
  CAST(session.exit_code AS TEXT) AS exitCode,
  session.exit_signal AS exitSignal,
  session.exit_observed_at AS exitObservedAt,
  session.deleted_at AS deletedAt, session.created_at AS createdAt,
  session.updated_at AS updatedAt, terminal.workspace_id AS workspaceId,
  CAST(terminal.workspace_revision AS TEXT) AS workspaceRevision,
  workspace.project_id AS projectId
  FROM terminal_live_sessions session
  JOIN terminals terminal ON terminal.terminal_id = session.terminal_id
  JOIN workspaces workspace ON workspace.workspace_id = terminal.workspace_id`;

export const hasLiveTerminalStorage = (database: DatabaseSync): boolean =>
  database
    .prepare(
      `SELECT 1 FROM sqlite_schema
       WHERE type = 'table' AND name = 'terminal_live_sessions'`,
    )
    .get() !== undefined;

const readLiveSessionRow = (
  database: DatabaseSync,
  terminalId: string,
): LiveSessionRow => {
  const row = database
    .prepare(`${liveSessionSelect} WHERE session.terminal_id = ?`)
    .get(terminalId);
  if (row === undefined) {
    throw makeNodeRuntimeError(
      "resource_not_found",
      "The live Terminal session was not found.",
    );
  }
  return decodeLiveSessionRow(row);
};

export const readLiveTerminalSessions = (
  database: DatabaseSync,
  terminalIds: readonly string[],
): ReadonlyMap<string, LiveTerminalSession> => {
  if (terminalIds.length === 0) return new Map();
  const placeholders = terminalIds.map(() => "?").join(", ");
  const rows = database
    .prepare(
      `${liveSessionSelect}
       WHERE session.terminal_id IN (${placeholders})
         AND session.deleted_at IS NULL`,
    )
    .all(...terminalIds)
    .map((row) => decodeLiveSessionRow(row));
  return new Map(
    rows.map((row) => [row.id, liveTerminalSessionFromRow(row)] as const),
  );
};

const decodeStoredFailure = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Unknown),
);

/** The stored failure of an unknown cleanup; the session schema checks its shape. */
const failureFromRow = (row: LiveSessionRow): unknown => {
  if (row.cleanupFailure === null) return;
  const failure = decodeStoredFailure(row.cleanupFailure);
  if (Option.isNone(failure)) {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The live Terminal cleanup failure is invalid.",
    );
  }
  return failure.value;
};

/** An unknown cleanup, with the host's failure when the Terminal kept one. */
const unknownCleanupFromRow = (row: LiveSessionRow, reason: string) => {
  const failure = failureFromRow(row);
  return {
    ...(failure === undefined ? {} : { failure }),
    reason,
    semantic: "known_identity_members" as const,
    state: "unknown" as const,
  };
};

const cleanupFromRow = (row: LiveSessionRow) => {
  if (row.cleanupState === "pending" && row.cleanupReason === null) {
    return {
      semantic: "known_identity_members" as const,
      state: "pending" as const,
    };
  }
  if (
    row.cleanupState === "known_identity_members_complete" &&
    row.cleanupReason === null
  ) {
    return {
      semantic: "known_identity_members_complete" as const,
      state: "known_identity_members_complete" as const,
      unknownSurvivorExclusion: "unavailable" as const,
    };
  }
  if (row.cleanupState === "unknown" && row.cleanupReason !== null) {
    return unknownCleanupFromRow(row, row.cleanupReason);
  }
  throw makeNodeRuntimeError(
    "storage_corrupt",
    "The live Terminal cleanup projection is invalid.",
  );
};

const exitFromRow = (row: LiveSessionRow) => {
  if (row.exitObservedAt === null) return;
  return {
    ...(row.exitCode === null ? {} : { code: Number(row.exitCode) }),
    observedAt: row.exitObservedAt,
    ...(row.exitSignal === null ? {} : { signal: row.exitSignal }),
  };
};

/**
 * `chunkHead` counts stored output, and the Node stores none (D-175), so it
 * stays 0; `terminal.read` reports the in-memory output head.
 */
export const liveTerminalSessionFromRow = (
  row: LiveSessionRow,
): LiveTerminalSession => {
  const cleanup = cleanupFromRow(row);
  const exit = exitFromRow(row);
  return liveTerminalSessionSchema.parse({
    capability: LIVE_TERMINAL_EXECUTION_CAPABILITY,
    chunkHead: "0",
    cleanup,
    createdAt: row.createdAt,
    eventHead: row.eventHead,
    ...(exit === undefined ? {} : { exit }),
    generation: row.generation,
    id: row.id,
    mutationHead: row.mutationHead,
    projectId: row.projectId,
    revision: row.revision,
    schemaVersion: LIVE_TERMINAL_SCHEMA_VERSION,
    state: row.state,
    updatedAt: row.updatedAt,
    viewport: { columns: row.columns, rows: row.rows },
    workspaceId: row.workspaceId,
    workspaceRevision: row.workspaceRevision,
  });
};

export const readLiveTerminalSession = (
  database: DatabaseSync,
  terminalId: string,
  options: { readonly includeDeleted?: boolean } = {},
): LiveTerminalSession => {
  const row = readLiveSessionRow(database, terminalId);
  if (row.deletedAt !== null && options.includeDeleted !== true) {
    throw makeNodeRuntimeError(
      "resource_not_found",
      "The live Terminal session was deleted.",
    );
  }
  return liveTerminalSessionFromRow(row);
};

export const readLiveTerminalSessionRow = readLiveSessionRow;
