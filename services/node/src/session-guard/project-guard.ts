import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import {
  DEFAULT_APPROVAL_GRANTS,
  DEFAULT_BROWSER_NETWORK,
  PROJECT_GUARD_AGGREGATE_TYPE,
  type ProjectGuard,
  type ProjectGuardConfirmParameters,
  projectGuardConfirmParametersSchema,
  type ProjectGuardConfirmResult,
  projectGuardConfirmResultSchema,
  projectGuardSchema,
  SESSION_GUARD_SCHEMA_VERSION,
} from "@maiaos/protocol";
import { Schema } from "effect";

import { commandReceiptFromPersisted } from "../command-receipt/storage/index.js";
import { makeNodeRuntimeError } from "../runtime/errors/index.js";
import {
  commitCommandWithMutation,
  findPersistedCommand,
  type PersistedCommand,
  type PersistedCommandResult,
} from "../storage/journal/index.js";

import { movedApprovalGrants, readProjectGuard } from "./limits.js";
import {
  approvalGrantsDigestPart,
  browserNetworkDigestPart,
  consumeProjectGuardPreview,
} from "./preview.js";

const CONFIRM_METHOD = "project.guard.confirm";

/** Binds a command id to the actor and exact input: a retry replays, a reuse conflicts. */
export const projectGuardRequestDigest = (
  actorId: string,
  parameters: ProjectGuardConfirmParameters,
): string =>
  createHash("sha256")
    .update(
      JSON.stringify([
        "maia.session-guard/command/v1",
        actorId,
        CONFIRM_METHOD,
        parameters.inputDigest,
        parameters.commandId,
        parameters.projectId,
        parameters.expectedRevision,
        parameters.limits.maxDepth,
        parameters.limits.maxLiveChildren,
        parameters.limits.maxMessagesPerMinute,
        parameters.limits.maxLeasesPerSession,
        ...approvalGrantsDigestPart(parameters.approvalGrants),
        ...browserNetworkDigestPart(parameters.browserNetwork),
      ]),
    )
    .digest("hex");

const storedResultSchema = Schema.fromJsonString(
  Schema.Struct({ guard: Schema.Record(Schema.String, Schema.Unknown) }),
);
const decodeStoredResult = Schema.decodeUnknownSync(storedResultSchema);

const confirmResult = (
  parameters: ProjectGuardConfirmParameters,
  persisted: PersistedCommandResult,
): ProjectGuardConfirmResult => {
  if (persisted.method !== CONFIRM_METHOD)
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The command identifier was already used for another request.",
    );
  return projectGuardConfirmResultSchema.parse({
    commandId: parameters.commandId,
    delivery: persisted.duplicate ? "duplicate" : "new",
    expectedRevision: parameters.expectedRevision,
    // A receipt written before the grants or the browser network existed replays with the defaults.
    guard: projectGuardSchema.parse({
      approvalGrants: DEFAULT_APPROVAL_GRANTS,
      browserNetwork: DEFAULT_BROWSER_NETWORK,
      ...decodeStoredResult(persisted.resultJson).guard,
    }),
    inputDigest: parameters.inputDigest,
    method: CONFIRM_METHOD,
    receipt: commandReceiptFromPersisted(parameters.commandId, persisted),
  });
};

const UPSERT_GUARD_SQL = `INSERT INTO project_session_guards(
  project_id, max_depth, max_live_children, max_messages_per_minute,
  max_leases_per_session, approval_coordinator, browser_network, updated_at
) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT(project_id) DO UPDATE SET
  max_depth = excluded.max_depth,
  max_live_children = excluded.max_live_children,
  max_messages_per_minute = excluded.max_messages_per_minute,
  max_leases_per_session = excluded.max_leases_per_session,
  approval_coordinator = excluded.approval_coordinator,
  browser_network = excluded.browser_network,
  updated_at = excluded.updated_at`;

const writeLimits = (
  database: DatabaseSync,
  guard: ProjectGuard,
  recordedAt: string,
): void => {
  database
    .prepare(UPSERT_GUARD_SQL)
    .run(
      guard.projectId,
      guard.limits.maxDepth,
      guard.limits.maxLiveChildren,
      guard.limits.maxMessagesPerMinute,
      guard.limits.maxLeasesPerSession,
      guard.approvalGrants.coordinator,
      guard.browserNetwork,
      recordedAt,
    );
};

type SetInput = {
  readonly actorId: string;
  readonly parameters: ProjectGuardConfirmParameters;
};

const nextGuard = (
  current: ProjectGuard,
  parameters: ProjectGuardConfirmParameters,
  recordedAt: string,
): ProjectGuard =>
  projectGuardSchema.parse({
    approvalGrants: movedApprovalGrants(
      current.approvalGrants,
      parameters.approvalGrants,
    ),
    browserNetwork: parameters.browserNetwork ?? current.browserNetwork,
    limits: parameters.limits,
    projectId: parameters.projectId,
    revision: (BigInt(parameters.expectedRevision) + 1n).toString(),
    schemaVersion: SESSION_GUARD_SCHEMA_VERSION,
    source: "project",
    updatedAt: recordedAt,
  });

type CommitInput = SetInput & {
  readonly guard: ProjectGuard;
  readonly requestDigest: string;
};

const journalInput = ({
  actorId,
  guard,
  parameters,
  requestDigest,
}: CommitInput): PersistedCommand => ({
  actorId,
  aggregateId: parameters.projectId,
  aggregateType: PROJECT_GUARD_AGGREGATE_TYPE,
  commandId: parameters.commandId,
  eventPayloadJson: JSON.stringify({
    approvalGrants: guard.approvalGrants,
    browserNetwork: guard.browserNetwork,
    limits: guard.limits,
    projectId: guard.projectId,
  }),
  eventType: "project.guard.changed",
  expectedRevision: BigInt(parameters.expectedRevision),
  method: CONFIRM_METHOD,
  requestDigest,
  resultJson: JSON.stringify({ guard }),
  targetId: parameters.projectId,
  targetType: PROJECT_GUARD_AGGREGATE_TYPE,
});

const commitGuard = (
  database: DatabaseSync,
  input: CommitInput,
  recordedAt: string,
): PersistedCommandResult =>
  commitCommandWithMutation({
    database,
    input: journalInput(input),
    mutate: () => {
      consumeProjectGuardPreview(database, input, recordedAt);
      writeLimits(database, input.guard, recordedAt);
    },
    recordedAt,
  });

/**
 * Replaces a Project's four limits, and moves the approval grants and browser network it names, at its exact revision. The journal's
 * compare-and-set on the revision rejects a concurrent change.
 */
export const confirmProjectGuard = (
  database: DatabaseSync,
  input: SetInput,
  recordedAt: string,
): ProjectGuardConfirmResult => {
  const parameters = projectGuardConfirmParametersSchema.parse(
    input.parameters,
  );
  const requestDigest = projectGuardRequestDigest(input.actorId, parameters);
  const existing = findPersistedCommand(database, {
    actorId: input.actorId,
    commandId: parameters.commandId,
    method: CONFIRM_METHOD,
    requestDigest,
  });
  if (existing !== undefined) return confirmResult(parameters, existing);
  const current = readProjectGuard(database, parameters.projectId);
  const guard = nextGuard(current, parameters, recordedAt);
  const persisted = commitGuard(
    database,
    { actorId: input.actorId, guard, parameters, requestDigest },
    recordedAt,
  );
  return confirmResult(parameters, persisted);
};
