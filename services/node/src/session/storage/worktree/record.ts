import type { DatabaseSync } from "node:sqlite";

import {
  SESSION_SETUP_SUBJECT_TYPE,
  SESSION_TEARDOWN_EVENT_VERSION,
  SESSION_TEARDOWN_SUBJECT_TYPE,
  type SessionTeardownReasonCode,
} from "@maiaos/protocol";
import { Schema } from "effect";

import { makeNodeRuntimeError } from "../../../runtime/errors/index.js";
import {
  appendDerivedEvent,
  getAggregateRevision,
} from "../../../storage/journal/index.js";
import { inImmediateTransaction } from "../../../storage/transaction/index.js";
import type { SessionWorktreeProjection } from "../record/index.js";

export type SessionWorktreeSetupState =
  "failed" | "none" | "pending" | "succeeded";

/** What creation records for a coding Session's own worktree. */
export type NewSessionWorktree = {
  readonly baseRef: string;
  readonly baseRevision: string;
  readonly branch: string;
  /** The git-ignored files copied in, never committed or diffed. */
  readonly copiedPaths: readonly string[];
  /** The Project setup command as read at creation; absent means none. */
  readonly setupCommand?: readonly string[];
  readonly sourceWorkspaceId: string;
  /** False when the Project turned worker Skills off at creation. */
  readonly workerSkills: boolean;
};

/** A Skill the Node injected, by name and SKILL.md digest. */
export type InjectedSkill = NonNullable<
  SessionWorktreeProjection["skills"]
>[number];

/** The Node-private record behind a coding Session's public worktree. */
export type SessionWorktreeRecord = SessionWorktreeProjection & {
  readonly branchRevision?: string;
  readonly cleanupOperationId?: string;
  readonly copiedPaths: readonly string[];
  readonly pruneAfter?: string;
  readonly sessionId: string;
  readonly setupCommand?: readonly string[];
  readonly snapshot?: "clean" | "committed";
  readonly sourceWorkspaceId: string;
  readonly workspaceId: string;
};

const corrupt = () =>
  makeNodeRuntimeError("storage_corrupt", "The Session worktree is invalid.");

const insertSql = `INSERT INTO session_worktrees(
  session_id, source_workspace_id, base_ref, base_revision, branch,
  copied_paths_json, setup_command_json, setup_state, state,
  worker_skills_json, created_at, updated_at
) VALUES (?, ?, ?, ?, ?, ?, NULLIF(?, ''), ?, 'active', NULLIF(?, ''), ?, ?)`;

const worktreeColumns = ({
  baseRef,
  baseRevision,
  branch,
  copiedPaths,
  setupCommand,
  sourceWorkspaceId,
  workerSkills,
}: NewSessionWorktree) => [
  sourceWorkspaceId,
  baseRef,
  baseRevision,
  branch,
  JSON.stringify(copiedPaths),
  setupCommand === undefined ? "" : JSON.stringify(setupCommand),
  setupCommand === undefined ? "none" : "pending",
  workerSkills ? "[]" : "",
];

export const insertSessionWorktree = (
  database: DatabaseSync,
  input: {
    readonly recordedAt: string;
    readonly sessionId: string;
    readonly worktree: NewSessionWorktree;
  },
): void => {
  database
    .prepare(insertSql)
    .run(
      input.sessionId,
      ...worktreeColumns(input.worktree),
      input.recordedAt,
      input.recordedAt,
    );
};

const skillsSchema = Schema.Array(
  Schema.Struct({ digest: Schema.String, name: Schema.String }),
);

const recordRowSchema = Schema.Struct({
  baseRef: Schema.String,
  baseRevision: Schema.String,
  branch: Schema.String,
  branchRevision: Schema.NullOr(Schema.String),
  cleanupOperationId: Schema.NullOr(Schema.String),
  copiedPathsJson: Schema.fromJsonString(Schema.Array(Schema.String)),
  pruneAfter: Schema.NullOr(Schema.String),
  sessionId: Schema.String,
  setupCommandJson: Schema.NullOr(
    Schema.fromJsonString(Schema.Array(Schema.String)),
  ),
  setupState: Schema.Literals(["failed", "none", "pending", "succeeded"]),
  snapshot: Schema.NullOr(Schema.Literals(["clean", "committed"])),
  sourceWorkspaceId: Schema.String,
  state: Schema.Literals(["active", "archived", "removed"]),
  workerSkillsJson: Schema.NullOr(Schema.fromJsonString(skillsSchema)),
  workspaceId: Schema.String,
});
const decodeRecordRow = Schema.decodeUnknownSync(recordRowSchema);

const recordSelect = `SELECT worktree.session_id AS sessionId,
  sessions.workspace_id AS workspaceId,
  worktree.source_workspace_id AS sourceWorkspaceId,
  worktree.base_ref AS baseRef, worktree.base_revision AS baseRevision,
  worktree.branch, worktree.setup_state AS setupState, worktree.state,
  worktree.setup_command_json AS setupCommandJson,
  worktree.copied_paths_json AS copiedPathsJson,
  worktree.snapshot, worktree.branch_revision AS branchRevision,
  worktree.prune_after AS pruneAfter,
  worktree.cleanup_operation_id AS cleanupOperationId,
  worktree.worker_skills_json AS workerSkillsJson
  FROM session_worktrees AS worktree
  JOIN sessions ON sessions.session_id = worktree.session_id`;

const optional = <TKey extends string, TValue>(
  key: TKey,
  value: null | TValue,
): Partial<Record<TKey, TValue>> =>
  value === null ? {} : ({ [key]: value } as Record<TKey, TValue>);

const recordFromRow = (row: unknown): SessionWorktreeRecord => {
  try {
    const value = decodeRecordRow(row);
    return {
      baseRef: value.baseRef,
      baseRevision: value.baseRevision,
      branch: value.branch,
      ...optional("branchRevision", value.branchRevision),
      ...optional("cleanupOperationId", value.cleanupOperationId),
      copiedPaths: value.copiedPathsJson,
      ...optional("pruneAfter", value.pruneAfter),
      sessionId: value.sessionId,
      setup: value.setupState,
      ...optional("setupCommand", value.setupCommandJson),
      ...optional("skills", value.workerSkillsJson),
      ...optional("snapshot", value.snapshot),
      sourceWorkspaceId: value.sourceWorkspaceId,
      state: value.state,
      workspaceId: value.workspaceId,
    };
  } catch {
    throw corrupt();
  }
};

export const readSessionWorktree = (
  database: DatabaseSync,
  sessionId: string,
): SessionWorktreeRecord | undefined => {
  const row = database
    .prepare(`${recordSelect} WHERE worktree.session_id = ?`)
    .get(sessionId);
  return row === undefined ? undefined : recordFromRow(row);
};

/** Whether any Session, whatever its state, uses the Workspace. */
export const isWorkspaceReferencedBySession = (
  database: DatabaseSync,
  workspaceId: string,
): boolean =>
  database
    .prepare("SELECT 1 FROM sessions WHERE workspace_id = ? LIMIT 1")
    .get(workspaceId) !== undefined;

export const requireSessionWorktree = (
  database: DatabaseSync,
  sessionId: string,
): SessionWorktreeRecord => {
  const record = readSessionWorktree(database, sessionId);
  if (record !== undefined) return record;
  throw makeNodeRuntimeError(
    "configuration_invalid",
    "The Session has no worktree of its own; only a coding Session does.",
  );
};

/** Archived worktrees whose delay has passed, oldest first. */
export const listDueSessionWorktrees = (
  database: DatabaseSync,
  now: string,
  limit: number,
): readonly SessionWorktreeRecord[] =>
  database
    .prepare(
      `${recordSelect} WHERE worktree.state = 'archived'
       AND worktree.prune_after <= ? ORDER BY worktree.prune_after LIMIT ?`,
    )
    .all(now, limit)
    .map(recordFromRow);

/** The outcome of a Session's setup: the digest of the script that ran, none when no script launched. */
type SetupResult = {
  readonly recordedAt: string;
  readonly sessionId: string;
  readonly setupDigest?: string;
  readonly state: "failed" | "succeeded";
};

const journalSetupResult = (database: DatabaseSync, input: SetupResult) => {
  appendDerivedEvent(database, {
    aggregateId: input.sessionId,
    aggregateType: SESSION_SETUP_SUBJECT_TYPE,
    kind: "session.setup.completed",
    payloadJson: JSON.stringify({
      sessionId: input.sessionId,
      ...(input.setupDigest === undefined
        ? {}
        : { setupDigest: input.setupDigest }),
      state: input.state,
    }),
    recordedAt: input.recordedAt,
  });
};

/**
 * The one-time setup moves from pending to its outcome; a failure may retry.
 * The result keeps the digest of the script that ran, and the event journal
 * records it.
 */
export const recordSessionWorktreeSetup = (
  database: DatabaseSync,
  input: SetupResult,
): void => {
  inImmediateTransaction(database, () => {
    const { changes } = database
      .prepare(
        `UPDATE session_worktrees
         SET setup_state = ?, setup_digest = NULLIF(?, ''), updated_at = ?
         WHERE session_id = ? AND setup_state IN ('pending', 'failed')`,
      )
      .run(
        input.state,
        input.setupDigest ?? "",
        input.recordedAt,
        input.sessionId,
      );
    if (changes === 0) return;
    journalSetupResult(database, input);
  });
};

const TEARDOWN_AGGREGATE_TYPE = SESSION_TEARDOWN_SUBJECT_TYPE;

/**
 * How a Session's teardown ended before the Node removed its worktree: it
 * ran and succeeded or failed, or the Node skipped it (an unconfirmed or
 * unreadable script). The digest names the confirmed scripts once the
 * teardown process started; the reason code says why it failed or why the
 * Node skipped it, and its words go to the log alone.
 */
export type SessionWorktreeTeardown = {
  readonly reasonCode?: SessionTeardownReasonCode;
  readonly sessionId: string;
  readonly state: "failed" | "skipped" | "succeeded";
  readonly teardownDigest?: string;
};

/** Whether the Node already recorded the Session's teardown, which then never runs again. */
export const sessionWorktreeTeardownRecorded = (
  database: DatabaseSync,
  sessionId: string,
): boolean =>
  getAggregateRevision(database, {
    aggregateId: sessionId,
    aggregateType: TEARDOWN_AGGREGATE_TYPE,
  }) !== undefined;

/**
 * Appends one `session.teardown.completed` event with the outcome to the
 * event journal; a second record for the same Session adds nothing.
 */
export const recordSessionWorktreeTeardown = (
  database: DatabaseSync,
  input: SessionWorktreeTeardown & { readonly recordedAt: string },
): void => {
  inImmediateTransaction(database, () => {
    if (sessionWorktreeTeardownRecorded(database, input.sessionId)) return;
    appendDerivedEvent(database, {
      aggregateId: input.sessionId,
      aggregateType: TEARDOWN_AGGREGATE_TYPE,
      kind: "session.teardown.completed",
      payloadJson: JSON.stringify({
        ...(input.reasonCode === undefined
          ? {}
          : { reasonCode: input.reasonCode }),
        sessionId: input.sessionId,
        state: input.state,
        ...(input.teardownDigest === undefined
          ? {}
          : { teardownDigest: input.teardownDigest }),
      }),
      recordedAt: input.recordedAt,
      version: SESSION_TEARDOWN_EVENT_VERSION,
    });
  });
};

/**
 * The Skills an active coding Session's latest launch injected; a Project
 * that turned worker Skills off keeps none.
 */
export const recordSessionWorktreeSkills = (
  database: DatabaseSync,
  input: {
    readonly recordedAt: string;
    readonly sessionId: string;
    readonly skills: readonly InjectedSkill[];
  },
): void => {
  database
    .prepare(
      `UPDATE session_worktrees SET worker_skills_json = ?, updated_at = ?
       WHERE session_id = ? AND state = 'active'
       AND worker_skills_json IS NOT NULL`,
    )
    .run(JSON.stringify(input.skills), input.recordedAt, input.sessionId);
};

/**
 * Start and resume refuse a Session after its archive, with or without a
 * worktree: an archived manager's slot may belong to a replacement now.
 */
export const requireNotArchived = (
  database: DatabaseSync,
  sessionId: string,
): void => {
  const record = readSessionWorktree(database, sessionId);
  const archived = database
    .prepare(
      "SELECT 1 AS archived FROM sessions WHERE session_id = ? AND archived_at IS NOT NULL",
    )
    .get(sessionId);
  if (
    archived === undefined &&
    (record === undefined || record.state === "active")
  )
    return;
  throw makeNodeRuntimeError(
    "storage_conflict",
    "The Session is archived; create a new Session from its branch.",
  );
};
