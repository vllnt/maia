import type { DatabaseSync, StatementSync } from "node:sqlite";

import {
  type ApprovalPrompt,
  EXECUTOR_IDS,
  protocolErrorCodeSchema,
  SESSION_PERMISSION_MODES,
  type SessionStatus,
  sessionStatusSchema,
  sessionUsageLimitSchema,
} from "@maiaos/protocol";
import {
  agentDefinitionReferenceSchema,
  agentDefinitionSnapshotSchema,
} from "@maiaos/protocol/agent-definition";
import { Schema } from "effect";

import { makeNodeRuntimeError } from "../../../runtime/errors/index.js";
import { decodePrompt, RAN_TURN_FILTER } from "../../activity/index.js";
import {
  executorFromJson,
  sessionExecutorJsonColumn,
} from "../executor/index.js";
import { sessionParentSql } from "../parent-link/index.js";
import {
  projectPersistedSession,
  requirePersistedSessionIdentity,
  type StoredSession,
} from "../projection/index.js";
import { toolSelectionOfRow } from "../tool-selection/index.js";

import { noteUnreadableFailure } from "./unreadable-failures.js";
import {
  sessionWorktreeJsonColumn,
  worktreeFromJson,
} from "./worktree-projection.js";

const executorProjection = ({
  executorEffortDefault,
  executorJson,
}: SessionRow): Pick<StoredSession, "executor" | "useDefaultEffort"> => {
  const executor = executorFromJson(executorJson);
  return {
    ...(executor === undefined ? {} : { executor }),
    ...(executorEffortDefault === 1n ? { useDefaultEffort: true } : {}),
  };
};

const worktreeProjection = (
  value: null | string,
): Pick<StoredSession, "worktree"> => {
  const worktree = worktreeFromJson(value);
  return worktree === undefined ? {} : { worktree };
};

const decodeLabels = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.String)),
);

const parentProjection = (
  parentSessionId: null | string,
): Pick<StoredSession, "parentSessionId"> =>
  parentSessionId === null ? {} : { parentSessionId };

const labelsProjection = (labelsJson: null | string) =>
  labelsJson === null ? {} : { labels: decodeLabels(labelsJson) };

const definitionProjection = (
  value: null | string,
): Pick<StoredSession, "agentDefinitionRef"> =>
  value === null
    ? {}
    : {
        agentDefinitionRef: agentDefinitionReferenceSchema.parse(
          JSON.parse(value),
        ),
      };

const decodeUsageLimit = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Unknown),
);

export const SESSION_AGGREGATE_TYPE = "session";

/** The stored columns; their checks bound the message to 1..256 bytes. */
const decodeStoredFailure = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({ code: Schema.String, message: Schema.String }),
  ),
);

/** Notes a Session whose stored failure the protocol cannot carry. */
type UnreadableFailureSink = (sessionId: string) => void;

/** The sink that records on `database` for the Node to report. */
export const noteSessionFailures =
  (database: DatabaseSync): UnreadableFailureSink =>
  (id) => {
    noteUnreadableFailure(database, { id, kind: "session" });
  };

/**
 * A stored failure the protocol cannot carry, such as one an older or newer
 * Node wrote, reads as no failure so the Session itself stays readable. A
 * recovering Session carries it as the reason its retries stopped.
 */
const failureProjection = (
  row: SessionRow,
  onUnreadable?: UnreadableFailureSink,
): Pick<StoredSession, "failure" | "recovery"> => {
  if (row.failureJson === null) return {};
  const stored = decodeStoredFailure(row.failureJson);
  if (
    stored._tag === "Some" &&
    protocolErrorCodeSchema.safeParse(stored.value.code).success
  )
    return row.state === "recovering"
      ? { recovery: stored.value }
      : { failure: stored.value };
  onUnreadable?.(row.id);
  return {};
};

const sessionRowSchema = Schema.Struct({
  activity: Schema.NullOr(Schema.String),
  archivedAt: Schema.NullOr(Schema.String),
  containment: Schema.NullOr(Schema.Literal("none")),
  createdAt: Schema.String,
  definitionRefJson: Schema.NullOr(Schema.String),
  executorEffortDefault: Schema.BigInt,
  executorJson: Schema.NullOr(Schema.String),
  failureJson: Schema.NullOr(Schema.String),
  id: Schema.String,
  labelsJson: Schema.NullOr(Schema.String),
  latestTurnId: Schema.NullOr(Schema.String),
  latestTurnState: Schema.NullOr(Schema.String),
  mcpServersJson: Schema.NullOr(Schema.String),
  parentSessionId: Schema.NullOr(Schema.String),
  permission: Schema.NullOr(Schema.String),
  pinnedAt: Schema.NullOr(Schema.String),
  profile: Schema.String,
  projectId: Schema.String,
  promptJson: Schema.NullOr(Schema.String),
  revision: Schema.BigInt,
  runtime: Schema.String,
  sequence: Schema.BigInt,
  state: Schema.String,
  status: Schema.NullOr(Schema.String),
  title: Schema.NullOr(Schema.String),
  toolsJson: Schema.NullOr(Schema.String),
  updatedAt: Schema.String,
  usageLimitJson: Schema.NullOr(Schema.String),
  wakeOnChildSettle: Schema.BigInt,
  workspaceId: Schema.String,
  workspaceRevision: Schema.BigInt,
  worktreeJson: Schema.NullOr(Schema.String),
});

export type SessionRow = typeof sessionRowSchema.Type;

const decodeSessionRowValue = Schema.decodeUnknownSync(sessionRowSchema);

export const statementWithBigInts = (
  database: DatabaseSync,
  sql: string,
): StatementSync => {
  const statement = database.prepare(sql);
  statement.setReadBigInts(true);
  return statement;
};

export const sessionSelect = `SELECT sessions.sequence,
  sessions.session_id AS id, sessions.workspace_id AS workspaceId,
  sessions.workspace_revision AS workspaceRevision, sessions.runtime,
  sessions.profile,
  CASE sessions.host_authority WHEN 1 THEN 'none' WHEN 0 THEN NULL
    ELSE 'malformed' END AS containment,
  sessions.permission_mode AS permission,
  (SELECT json_extract(snapshot_json, '$.reference') FROM session_agent_definitions
    WHERE session_id = sessions.session_id) AS definitionRefJson,
  sessions.executor_effort_default AS executorEffortDefault,
  ${sessionExecutorJsonColumn},
  ${sessionWorktreeJsonColumn},
  (SELECT json_object('code', failure_code, 'message', failure_message)
    FROM session_runtime_activations
    WHERE session_id = sessions.session_id
      AND sessions.state IN ('failed', 'recovering')
      AND failure_code IS NOT NULL) AS failureJson,
  sessions.activity,
  (SELECT turn_id FROM session_turns WHERE session_id = sessions.session_id
    AND ${RAN_TURN_FILTER}
    ORDER BY sequence DESC LIMIT 1) AS latestTurnId,
  (SELECT state FROM session_turns WHERE session_id = sessions.session_id
    AND ${RAN_TURN_FILTER}
    ORDER BY sequence DESC LIMIT 1) AS latestTurnState,
  sessions.status,
  ${sessionParentSql} AS parentSessionId,
  (SELECT record_json FROM session_approvals
    WHERE approval_id = sessions.status_approval_id) AS promptJson,
  sessions.state, sessions.revision, sessions.title,
  sessions.labels_json AS labelsJson,
  sessions.wake_on_child_settle AS wakeOnChildSettle,
  sessions.archived_at AS archivedAt, sessions.pinned_at AS pinnedAt,
  (SELECT json_patch(json_object('replayable', json(CASE replayable WHEN 1 THEN 'true' ELSE 'false' END),
      'snoozed', json(CASE snoozed WHEN 1 THEN 'true' ELSE 'false' END), 'turnId', turn_id),
      json_object('resetAt', reset_at)) FROM session_usage_limits
    WHERE session_id = sessions.session_id) AS usageLimitJson,
  (SELECT tools_json FROM session_tool_selections
    WHERE session_id = sessions.session_id) AS toolsJson,
  (SELECT mcp_servers_json FROM session_tool_selections
    WHERE session_id = sessions.session_id) AS mcpServersJson,
  sessions.created_at AS createdAt,
  sessions.updated_at AS updatedAt, workspaces.project_id AS projectId
  FROM sessions
  JOIN workspaces ON workspaces.workspace_id = sessions.workspace_id`;

export const decodeSessionRow = (row: unknown): SessionRow =>
  decodeSessionRowValue(row);

/**
 * The status and prompt a Session shows. A stored value outside the closed
 * status schema, or a waiting status whose approval record cannot supply a
 * matching prompt, reads as `unknown` with none, so a damaged row never makes
 * the Session unreadable.
 */
const statusFields = (
  row: SessionRow,
): { prompt?: ApprovalPrompt; status?: SessionStatus } => {
  if (row.status === null) return {};
  const decoded = sessionStatusSchema.safeParse(row.status);
  if (!decoded.success) return { status: "unknown" };
  const status = decoded.data;
  if (status !== "question" && status !== "approval") return { status };
  const prompt = decodePrompt(row.promptJson);
  return prompt === undefined ||
    (status === "question") !== (prompt.kind === "question")
    ? { status: "unknown" }
    : { prompt, status };
};

const listedFields = (
  fields: { prompt?: ApprovalPrompt; status?: SessionStatus },
  listing: boolean,
) =>
  listing && fields.prompt !== undefined
    ? { ...fields, prompt: listedPrompt(fields.prompt) }
    : fields;

/** A listing names the prompt and never carries its text or options. */
const listedPrompt = ({
  approvalId,
  expiresAt,
  kind,
}: ApprovalPrompt): ApprovalPrompt => ({ approvalId, expiresAt, kind });

/**
 * What a Session is doing, the prompt it waits on and how its newest turn
 * ended: read by `session.list` and `session.show`, which add them to the
 * Session. A listing (`listing: true`) keeps the prompt's ID, kind and expiry,
 * so a page of 100 Sessions cannot pass the response limit.
 */
export const observedFields = (
  row: SessionRow,
  listing = false,
): {
  activity?: string;
  latestTurnState?: string;
  prompt?: ApprovalPrompt;
  status?: string;
} => ({
  ...(row.activity === null ? {} : { activity: row.activity }),
  ...(row.latestTurnState === null
    ? {}
    : { latestTurnState: row.latestTurnState }),
  ...listedFields(statusFields(row), listing),
});

/** The stored permission mode, or a corrupt-storage failure for a value no vendor defines. */
const storedPermission = (value: string) => {
  const mode = [
    ...SESSION_PERMISSION_MODES[EXECUTOR_IDS.claudeCode],
    ...SESSION_PERMISSION_MODES[EXECUTOR_IDS.codex],
  ].find((candidate) => candidate === value);
  if (mode === undefined)
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The persisted session permission mode is invalid.",
    );
  return mode;
};

/** A host-authority Session's containment and its fixed permission mode. */
const hostProjection = (row: SessionRow) => ({
  ...(row.containment === null ? {} : { containment: row.containment }),
  ...(row.permission === null
    ? {}
    : { permission: storedPermission(row.permission) }),
});

/** What the Session's creator chose: its title, labels, parent wakes and tool set. */
const creatorChoices = (
  row: SessionRow,
): Pick<
  StoredSession,
  "labels" | "mcpServers" | "title" | "tools" | "wakeOnChildSettle"
> => ({
  ...(row.title === null ? {} : { title: row.title }),
  ...toolSelectionOfRow({
    mcpServersJson: row.mcpServersJson,
    toolsJson: row.toolsJson,
  }),
  ...labelsProjection(row.labelsJson),
  ...(row.wakeOnChildSettle === 1n ? { wakeOnChildSettle: true } : {}),
});

/** When a person archived and pinned the Session; each absent until then. */
const marks = (
  row: SessionRow,
): Pick<StoredSession, "archivedAt" | "pinnedAt"> => ({
  ...(row.archivedAt === null ? {} : { archivedAt: row.archivedAt }),
  ...(row.pinnedAt === null ? {} : { pinnedAt: row.pinnedAt }),
});

const usageLimitProjection = (json: null | string) =>
  json === null
    ? {}
    : { usageLimit: sessionUsageLimitSchema.parse(decodeUsageLimit(json)) };

const activityProjection = (
  row: SessionRow,
  onUnreadable?: UnreadableFailureSink,
) => ({
  ...failureProjection(row, onUnreadable),
  ...(row.latestTurnId === null ? {} : { latestTurnId: row.latestTurnId }),
});

export const sessionFromRow = (
  row: SessionRow,
  onUnreadable?: UnreadableFailureSink,
): StoredSession => {
  const identity = requirePersistedSessionIdentity(row);
  return {
    ...projectPersistedSession({
      createdAt: row.createdAt,
      id: row.id,
      ...identity,
      projectId: row.projectId,
      revision: row.revision.toString(),
      schemaVersion: 3,
      state: row.state,
      updatedAt: row.updatedAt,
      workspaceId: row.workspaceId,
      workspaceRevision: row.workspaceRevision.toString(),
    }),
    ...identity,
    ...hostProjection(row),
    ...definitionProjection(row.definitionRefJson),
    ...executorProjection(row),
    ...activityProjection(row, onUnreadable),
    ...parentProjection(row.parentSessionId),
    ...creatorChoices(row),
    ...marks(row),
    ...usageLimitProjection(row.usageLimitJson),
    ...worktreeProjection(row.worktreeJson),
  };
};

// Node-private access; public Session projections contain the exact pin, not the snapshot.
export const readDefinitionSnapshot = (
  database: DatabaseSync,
  sessionId: string,
) => {
  const row = database
    .prepare(
      "SELECT snapshot_json AS snapshotJson FROM session_agent_definitions WHERE session_id = ?",
    )
    .get(sessionId);
  if (row === undefined) return;
  try {
    const decoded = Schema.decodeUnknownSync(
      Schema.Struct({ snapshotJson: Schema.String }),
    )(row);
    return agentDefinitionSnapshotSchema.parse(
      JSON.parse(decoded.snapshotJson),
    );
  } catch {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The persisted Agent definition snapshot is invalid.",
    );
  }
};

export const readSessionRow = (
  database: DatabaseSync,
  sessionId: string,
): SessionRow => {
  const row = statementWithBigInts(
    database,
    `${sessionSelect} WHERE sessions.session_id = ?`,
  ).get(sessionId);
  if (row === undefined) {
    throw makeNodeRuntimeError(
      "resource_not_found",
      "The Session was not found on this Node. Select the Node that holds it, then try again.",
    );
  }
  return decodeSessionRow(row);
};

export const readSession = (
  database: DatabaseSync,
  sessionId: string,
): StoredSession =>
  sessionFromRow(
    readSessionRow(database, sessionId),
    noteSessionFailures(database),
  );
