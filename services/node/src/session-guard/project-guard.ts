import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import {
  PROJECT_GUARD_AGGREGATE_TYPE,
  type ProjectGuard,
  projectGuardSchema,
  type ProjectGuardSetParameters,
  projectGuardSetParametersSchema,
  type ProjectGuardSetResult,
  projectGuardSetResultSchema,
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

import { readProjectGuard } from "./limits.js";

const SET_METHOD = "project.guard.set";

/** Binds a command id to the actor and exact input: a retry replays, a reuse conflicts. */
export const projectGuardRequestDigest = (
  actorId: string,
  parameters: ProjectGuardSetParameters,
): string =>
  createHash("sha256")
    .update(
      JSON.stringify([
        "maia.session-guard/command/v1",
        actorId,
        SET_METHOD,
        parameters.commandId,
        parameters.projectId,
        parameters.expectedRevision,
        parameters.limits.maxDepth,
        parameters.limits.maxLiveChildren,
        parameters.limits.maxMessagesPerMinute,
        parameters.limits.maxLeasesPerSession,
      ]),
    )
    .digest("hex");

const storedResultSchema = Schema.fromJsonString(
  Schema.Struct({ guard: Schema.Unknown }),
);
const decodeStoredResult = Schema.decodeUnknownSync(storedResultSchema);

const setResult = (
  parameters: ProjectGuardSetParameters,
  persisted: PersistedCommandResult,
): ProjectGuardSetResult => {
  if (persisted.method !== SET_METHOD)
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The command identifier was already used for another request.",
    );
  return projectGuardSetResultSchema.parse({
    commandId: parameters.commandId,
    delivery: persisted.duplicate ? "duplicate" : "new",
    expectedRevision: parameters.expectedRevision,
    guard: projectGuardSchema.parse(
      decodeStoredResult(persisted.resultJson).guard,
    ),
    method: SET_METHOD,
    receipt: commandReceiptFromPersisted(parameters.commandId, persisted),
  });
};

const writeLimits = (
  database: DatabaseSync,
  guard: ProjectGuard,
  recordedAt: string,
): void => {
  database
    .prepare(
      `INSERT INTO project_session_guards(
         project_id, max_depth, max_live_children, max_messages_per_minute,
         max_leases_per_session, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(project_id) DO UPDATE SET
         max_depth = excluded.max_depth,
         max_live_children = excluded.max_live_children,
         max_messages_per_minute = excluded.max_messages_per_minute,
         max_leases_per_session = excluded.max_leases_per_session,
         updated_at = excluded.updated_at`,
    )
    .run(
      guard.projectId,
      guard.limits.maxDepth,
      guard.limits.maxLiveChildren,
      guard.limits.maxMessagesPerMinute,
      guard.limits.maxLeasesPerSession,
      recordedAt,
    );
};

type SetInput = {
  readonly actorId: string;
  readonly parameters: ProjectGuardSetParameters;
};

const nextGuard = (
  parameters: ProjectGuardSetParameters,
  recordedAt: string,
): ProjectGuard =>
  projectGuardSchema.parse({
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
    limits: guard.limits,
    projectId: guard.projectId,
  }),
  eventType: "project.guard.changed",
  expectedRevision: BigInt(parameters.expectedRevision),
  method: SET_METHOD,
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
      writeLimits(database, input.guard, recordedAt);
    },
    recordedAt,
  });

/**
 * Replaces a Project's four limits at its exact revision. The journal's
 * compare-and-set on the revision rejects a concurrent change.
 */
export const setProjectGuard = (
  database: DatabaseSync,
  input: SetInput,
  recordedAt: string,
): ProjectGuardSetResult => {
  const parameters = projectGuardSetParametersSchema.parse(input.parameters);
  const requestDigest = projectGuardRequestDigest(input.actorId, parameters);
  const existing = findPersistedCommand(database, {
    actorId: input.actorId,
    commandId: parameters.commandId,
    method: SET_METHOD,
    requestDigest,
  });
  if (existing !== undefined) return setResult(parameters, existing);
  readProjectGuard(database, parameters.projectId);
  const guard = nextGuard(parameters, recordedAt);
  const persisted = commitGuard(
    database,
    { actorId: input.actorId, guard, parameters, requestDigest },
    recordedAt,
  );
  return setResult(parameters, persisted);
};
