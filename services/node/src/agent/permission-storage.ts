import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import {
  type AgentPermissionConfirmParameters,
  agentPermissionConfirmParametersSchema,
  agentPermissionConfirmResultSchema,
  type AgentPermissionGrant,
  agentPermissionGrantSchema,
  type AgentPermissionPreviewParameters,
  agentPermissionPreviewParametersSchema,
  agentPermissionPreviewResultSchema,
} from "@maiaos/protocol";
import {
  type AgentDefinitionReference,
  encodeAgentDefinition,
  LOCAL_NODE_METHOD_EXPOSURE,
} from "@maiaos/protocol/agent-definition";
import * as Schema from "effect/Schema";

import { commandReceiptFromPersisted } from "../command-receipt/storage/codec.js";
import { makeNodeRuntimeError } from "../runtime/errors.js";
import { showSession } from "../session/storage/record/queries.js";
import {
  readDefinitionSnapshot,
  readSession,
  statementWithBigInts,
} from "../session/storage/record/record.js";
import {
  commitCommandWithMutation,
  findPersistedCommand,
  type PersistedCommandResult,
} from "../storage/journal/journal.js";

const method = "session.agent-permission.confirm";
const aggregateType = "session-agent-permission";
const sha256 = (text: string) =>
  createHash("sha256").update(text, "utf8").digest("hex");
const reject = () =>
  makeNodeRuntimeError(
    "storage_conflict",
    "The Agent permission review is unavailable, stale, or does not match its exact scope.",
  );
const normalize = (parameters: AgentPermissionPreviewParameters) => ({
  commandId: parameters.commandId,
  definitionRef: {
    contentDigest: parameters.definitionRef.contentDigest,
    key: parameters.definitionRef.key,
    version: parameters.definitionRef.version,
  },
  expectedSessionRevision: parameters.expectedSessionRevision,
  expectedWorkspaceRevision: parameters.expectedWorkspaceRevision,
  operationIds: [...new Set(parameters.operationIds)].sort(),
  sessionId: parameters.sessionId,
  workspaceId: parameters.workspaceId,
});
const inputDigest = (
  actorId: string,
  parameters: AgentPermissionPreviewParameters,
) =>
  `sha256:${sha256(JSON.stringify({ actorId, method, parameters: normalize(parameters) }))}`;
const requestDigest = (
  actorId: string,
  parameters: AgentPermissionConfirmParameters,
) =>
  sha256(
    JSON.stringify({
      actorId,
      inputDigest: parameters.inputDigest,
      method,
      parameters: normalize(parameters),
      proof: parameters.proof,
    }),
  );

const workspaceRow = Schema.Struct({
  revision: Schema.BigInt,
  state: Schema.String,
});
const readPermissionScope = (
  database: DatabaseSync,
  parameters: AgentPermissionPreviewParameters,
) => {
  const session = readSession(database, parameters.sessionId);
  const snapshot = readDefinitionSnapshot(database, parameters.sessionId);
  const row = statementWithBigInts(
    database,
    "SELECT revision, state FROM workspaces WHERE workspace_id = ?",
  ).get(parameters.workspaceId);
  if (row === undefined || snapshot === undefined) throw reject();
  const workspace = Schema.decodeUnknownSync(workspaceRow)(row);
  return { session, snapshot, workspace };
};
const verifyScope = (
  database: DatabaseSync,
  parameters: AgentPermissionPreviewParameters,
) => {
  const { session, snapshot, workspace } = readPermissionScope(
    database,
    parameters,
  );
  if (
    session.workspaceId !== parameters.workspaceId ||
    session.revision !== parameters.expectedSessionRevision ||
    session.workspaceRevision !== parameters.expectedWorkspaceRevision ||
    workspace.revision.toString() !== parameters.expectedWorkspaceRevision ||
    workspace.state !== "ready" ||
    session.state !== "idle" ||
    snapshot.reference.key !== parameters.definitionRef.key ||
    snapshot.reference.version !== parameters.definitionRef.version ||
    snapshot.reference.contentDigest !==
      parameters.definitionRef.contentDigest ||
    `sha256:${sha256(encodeAgentDefinition(snapshot.definition))}` !==
      parameters.definitionRef.contentDigest ||
    parameters.operationIds.some(
      (id) =>
        LOCAL_NODE_METHOD_EXPOSURE[id] !== "eligible" ||
        !snapshot.definition.requestedOperationIds.includes(id),
    )
  )
    throw reject();
};

export const readAgentPermissionGrant = (
  database: DatabaseSync,
  sessionId: string,
): AgentPermissionGrant | undefined => {
  const row = database
    .prepare(
      "SELECT grant_json AS grantJson FROM session_agent_permissions WHERE session_id = ?",
    )
    .get(sessionId);
  if (row === undefined) return;
  try {
    const { grantJson } = Schema.decodeUnknownSync(
      Schema.Struct({ grantJson: Schema.String }),
    )(row);
    const grant = agentPermissionGrantSchema.parse(JSON.parse(grantJson));
    if (grant.sessionId !== sessionId) throw reject();
    return grant;
  } catch {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The persisted Agent permission grant is invalid.",
    );
  }
};

// Trusted Node composition input, not a wire credential or worker assertion.
export type AgentWorkerReadBinding = {
  readonly definitionRef: AgentDefinitionReference;
  readonly grantRevision: string;
  readonly sessionId: string;
  readonly sessionRevision: string;
  readonly workspaceId: string;
  readonly workspaceRevision: string;
};

export const dispatchAgentSessionShow = (
  database: DatabaseSync,
  binding: AgentWorkerReadBinding,
) => {
  const grant = readAgentPermissionGrant(database, binding.sessionId);
  if (
    grant?.revision !== binding.grantRevision ||
    grant.sessionId !== binding.sessionId ||
    grant.workspaceId !== binding.workspaceId ||
    grant.expectedSessionRevision !== binding.sessionRevision ||
    grant.expectedWorkspaceRevision !== binding.workspaceRevision ||
    grant.definitionRef.key !== binding.definitionRef.key ||
    grant.definitionRef.version !== binding.definitionRef.version ||
    grant.definitionRef.contentDigest !== binding.definitionRef.contentDigest ||
    !grant.operationIds.includes("session.show")
  )
    throw reject();
  // Synchronous SQLite reads and projection cannot yield to grant/scope mutation.
  // The issuance scope requires idle; activation remains disabled.
  verifyScope(database, grant);
  return showSession(database, binding.sessionId);
};

// Bounded by the number of Sessions: one pending review and one immutable grant
// per Session. Replacing a review invalidates its previous proof, not its receipt.
export const previewAgentPermission = (
  database: DatabaseSync,
  input: {
    readonly actorId: string;
    readonly parameters: AgentPermissionPreviewParameters;
    readonly proof: string;
  },
  recordedAt: string,
) => {
  const parameters = normalize(
    agentPermissionPreviewParametersSchema.parse(input.parameters),
  );
  verifyScope(database, parameters);
  if (readAgentPermissionGrant(database, parameters.sessionId) !== undefined)
    throw reject();
  const digest = inputDigest(input.actorId, parameters);
  const result = agentPermissionPreviewResultSchema.parse({
    ...parameters,
    actorId: input.actorId,
    expiresAt: new Date(Date.parse(recordedAt) + 120_000).toISOString(),
    inputDigest: digest,
    issuedAt: recordedAt,
    method: "session.agent-permission.preview",
    proof: input.proof,
  });
  persistPreview(database, result);
  return result;
};
const persistPreview = (
  database: DatabaseSync,
  preview: ReturnType<typeof agentPermissionPreviewResultSchema.parse>,
) => {
  database
    .prepare(
      `INSERT INTO session_agent_permission_previews
    (session_id, command_id, actor_id, input_digest, proof_digest, issued_at, expires_at, scope_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(session_id) DO UPDATE SET command_id = excluded.command_id,
    actor_id = excluded.actor_id, input_digest = excluded.input_digest,
    proof_digest = excluded.proof_digest, issued_at = excluded.issued_at,
    expires_at = excluded.expires_at, scope_json = excluded.scope_json`,
    )
    .run(
      preview.sessionId,
      preview.commandId,
      preview.actorId,
      preview.inputDigest,
      sha256(preview.proof),
      preview.issuedAt,
      preview.expiresAt,
      JSON.stringify(normalize(preview)),
    );
};
const previewRow = Schema.Struct({
  actorId: Schema.String,
  commandId: Schema.String,
  expiresAt: Schema.String,
  inputDigest: Schema.String,
  issuedAt: Schema.String,
  proofDigest: Schema.String,
  scopeJson: Schema.String,
});
type PermissionConfirmation = {
  readonly actorId: string;
  readonly parameters: AgentPermissionConfirmParameters;
};
const verifyPreview = (
  database: DatabaseSync,
  input: PermissionConfirmation,
  recordedAt: string,
) => {
  const { actorId, parameters } = input;
  const row = database
    .prepare(
      `SELECT actor_id AS actorId, command_id AS commandId,
    expires_at AS expiresAt, input_digest AS inputDigest, issued_at AS issuedAt,
    proof_digest AS proofDigest, scope_json AS scopeJson
    FROM session_agent_permission_previews WHERE session_id = ?`,
    )
    .get(parameters.sessionId);
  if (row === undefined) throw reject();
  const preview = Schema.decodeUnknownSync(previewRow)(row);
  const now = Date.parse(recordedAt);
  if (
    preview.actorId !== actorId ||
    preview.commandId !== parameters.commandId ||
    preview.inputDigest !== parameters.inputDigest ||
    preview.inputDigest !== inputDigest(actorId, parameters) ||
    preview.proofDigest !== sha256(parameters.proof) ||
    preview.scopeJson !== JSON.stringify(normalize(parameters)) ||
    !Number.isFinite(now) ||
    now < Date.parse(preview.issuedAt) ||
    now >= Date.parse(preview.expiresAt)
  )
    throw reject();
};
const resultFromCommand = (
  commandId: string,
  persisted: PersistedCommandResult,
) =>
  agentPermissionConfirmResultSchema.parse({
    delivery: persisted.duplicate ? "duplicate" : "new",
    grant: JSON.parse(persisted.resultJson),
    method,
    receipt: commandReceiptFromPersisted(commandId, persisted),
  });
export const confirmAgentPermission = (
  database: DatabaseSync,
  input: PermissionConfirmation,
  recordedAt: string,
) => {
  const parameters = agentPermissionConfirmParametersSchema.parse(
    input.parameters,
  );
  const digest = requestDigest(input.actorId, parameters);
  // Receipt recovery precedes mutable scope, consumed review, and expiry checks.
  const existing = findPersistedCommand(database, {
    actorId: input.actorId,
    commandId: parameters.commandId,
    method,
    requestDigest: digest,
  });
  if (existing !== undefined)
    return resultFromCommand(parameters.commandId, existing);
  verifyPreview(database, { actorId: input.actorId, parameters }, recordedAt);
  verifyScope(database, parameters);
  if (readAgentPermissionGrant(database, parameters.sessionId) !== undefined)
    throw reject();
  const grant = agentPermissionGrantSchema.parse({
    ...normalize(parameters),
    actorId: input.actorId,
    grantedAt: recordedAt,
    inputDigest: parameters.inputDigest,
    revision: "1",
  });
  return commitGrant(database, grant, { digest, parameters, recordedAt });
};
const commitGrant = (
  database: DatabaseSync,
  grant: AgentPermissionGrant,
  context: {
    readonly digest: string;
    readonly parameters: AgentPermissionConfirmParameters;
    readonly recordedAt: string;
  },
) => {
  const { digest, parameters, recordedAt } = context;
  const persisted = commitCommandWithMutation({
    database,
    input: grantCommand(grant, digest),
    mutate: () => {
      verifyPreview(
        database,
        { actorId: grant.actorId, parameters },
        recordedAt,
      );
      verifyScope(database, parameters);
      persistGrant(database, grant);
    },
    recordedAt,
  });
  return resultFromCommand(parameters.commandId, persisted);
};
const grantCommand = (grant: AgentPermissionGrant, digest: string) => ({
  actorId: grant.actorId,
  aggregateId: grant.sessionId,
  aggregateType,
  commandId: grant.commandId,
  eventPayloadJson: JSON.stringify(grant),
  eventType: "session.agent-permission.granted",
  expectedRevision: 0n,
  method,
  requestDigest: digest,
  resultJson: JSON.stringify(grant),
  targetId: grant.sessionId,
  targetType: aggregateType,
});
const persistGrant = (database: DatabaseSync, grant: AgentPermissionGrant) => {
  database
    .prepare(
      "INSERT INTO session_agent_permissions(session_id, grant_json) VALUES (?, ?)",
    )
    .run(grant.sessionId, JSON.stringify(grant));
  database
    .prepare(
      "DELETE FROM session_agent_permission_previews WHERE session_id = ?",
    )
    .run(grant.sessionId);
};
