import type { DatabaseSync } from "node:sqlite";

import {
  type ApprovalGrants,
  DEFAULT_APPROVAL_GRANTS,
  DEFAULT_BROWSER_NETWORK,
  DEFAULT_SESSION_GUARD_LIMITS,
  PROJECT_GUARD_AGGREGATE_TYPE,
  type ProjectGuard,
  projectGuardSchema,
  SESSION_GUARD_SCHEMA_VERSION,
  type SessionGuardLimits,
} from "@maiaos/protocol";
import { Schema } from "effect";

import { makeNodeRuntimeError } from "../runtime/errors/index.js";

const guardRowSchema = Schema.Struct({
  approvalCoordinator: Schema.String,
  browserNetwork: Schema.String,
  maxDepth: Schema.Number,
  maxLeasesPerSession: Schema.Number,
  maxLiveChildren: Schema.Number,
  maxMessagesPerMinute: Schema.Number,
  revision: Schema.NullOr(Schema.Union([Schema.Number, Schema.BigInt])),
  updatedAt: Schema.String,
});
const decodeGuardRow = Schema.decodeUnknownSync(guardRowSchema);
const projectRowSchema = Schema.Struct({ projectId: Schema.String });
const decodeProjectRow = Schema.decodeUnknownSync(projectRowSchema);

const requireProject = (database: DatabaseSync, projectId: string): void => {
  const row = database
    .prepare(
      "SELECT project_id AS projectId FROM projects WHERE project_id = ?",
    )
    .get(projectId);
  if (row !== undefined) {
    decodeProjectRow(row);
    return;
  }
  throw makeNodeRuntimeError(
    "resource_not_found",
    "The Project was not found.",
  );
};

const readGuardRow = (database: DatabaseSync, projectId: string) =>
  database
    .prepare(
      `SELECT guards.approval_coordinator AS approvalCoordinator,
         guards.browser_network AS browserNetwork,
         guards.max_depth AS maxDepth,
         guards.max_leases_per_session AS maxLeasesPerSession,
         guards.max_live_children AS maxLiveChildren,
         guards.max_messages_per_minute AS maxMessagesPerMinute,
         revisions.revision AS revision, guards.updated_at AS updatedAt
       FROM project_session_guards AS guards
       LEFT JOIN aggregate_revisions AS revisions
         ON revisions.aggregate_type = ? AND revisions.aggregate_id = guards.project_id
       WHERE guards.project_id = ?`,
    )
    .get(PROJECT_GUARD_AGGREGATE_TYPE, projectId);

/** The guards a person set for a Project, or the defaults at revision 0. */
export const readProjectGuard = (
  database: DatabaseSync,
  projectId: string,
): ProjectGuard => {
  requireProject(database, projectId);
  const row = readGuardRow(database, projectId);
  if (row === undefined)
    return projectGuardSchema.parse({
      approvalGrants: DEFAULT_APPROVAL_GRANTS,
      browserNetwork: DEFAULT_BROWSER_NETWORK,
      limits: DEFAULT_SESSION_GUARD_LIMITS,
      projectId,
      revision: "0",
      schemaVersion: SESSION_GUARD_SCHEMA_VERSION,
      source: "default",
    });
  return projectedGuard(projectId, decodeGuardRow(row));
};

/** Limits without their revision are not trusted, never read as defaults. */
const projectedGuard = (
  projectId: string,
  value: typeof guardRowSchema.Type,
): ProjectGuard => {
  if (value.revision === null)
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The Project guards have no revision.",
    );
  return projectGuardSchema.parse({
    approvalGrants: { coordinator: value.approvalCoordinator },
    browserNetwork: value.browserNetwork,
    limits: {
      maxDepth: value.maxDepth,
      maxLeasesPerSession: value.maxLeasesPerSession,
      maxLiveChildren: value.maxLiveChildren,
      maxMessagesPerMinute: value.maxMessagesPerMinute,
    },
    projectId,
    revision: value.revision.toString(),
    schemaVersion: SESSION_GUARD_SCHEMA_VERSION,
    source: "project",
    updatedAt: value.updatedAt,
  });
};

const sessionProjectSchema = Schema.Struct({ projectId: Schema.String });
const decodeSessionProject = Schema.decodeUnknownSync(sessionProjectSchema);

/** The Project of a Session, through its Workspace. */
export const readSessionProjectId = (
  database: DatabaseSync,
  sessionId: string,
): string => {
  const row = database
    .prepare(
      `SELECT workspaces.project_id AS projectId FROM sessions
       JOIN workspaces ON workspaces.workspace_id = sessions.workspace_id
       WHERE sessions.session_id = ?`,
    )
    .get(sessionId);
  if (row !== undefined) return decodeSessionProject(row).projectId;
  throw makeNodeRuntimeError(
    "resource_not_found",
    "The Session was not found.",
  );
};

/** The limits that bound a Session: those of its Project. */
export const sessionGuardLimits = (
  database: DatabaseSync,
  sessionId: string,
): SessionGuardLimits =>
  readProjectGuard(database, readSessionProjectId(database, sessionId)).limits;

/** The grants a change leaves: those it names, and the current ones for the rest. */
export const movedApprovalGrants = (
  current: ApprovalGrants,
  change: Partial<ApprovalGrants> | undefined,
): ApprovalGrants => ({
  coordinator: change?.coordinator ?? current.coordinator,
});

/** The guard of the Project a Session belongs to: the grants a coordinator acts under, and the revision that set them (D-199). */
export const sessionProjectGuard = (
  database: DatabaseSync,
  sessionId: string,
): ProjectGuard =>
  readProjectGuard(database, readSessionProjectId(database, sessionId));
