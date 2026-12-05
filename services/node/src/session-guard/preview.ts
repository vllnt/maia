import { createHash, randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import {
  type ApprovalGrants,
  type ProjectGuard,
  type ProjectGuardConfirmParameters,
  type ProjectGuardPreviewParameters,
  projectGuardPreviewParametersSchema,
  type ProjectGuardPreviewResult,
  projectGuardPreviewResultSchema,
} from "@maiaos/protocol";
import { DateTime, Schema } from "effect";

import { makeNodeRuntimeError } from "../runtime/errors/index.js";

import { movedApprovalGrants, readProjectGuard } from "./limits.js";

/** A proof confirms its exact change within 30 seconds, once. */
const PREVIEW_TTL_SECONDS = 30;
const MAXIMUM_PREVIEWS = 256;

const sha256 = (value: string): string =>
  `sha256:${createHash("sha256").update(value).digest("hex")}`;

/** The grants a digest binds; a change that names none digests as before grants existed. */
export const approvalGrantsDigestPart = (
  grants: Partial<ApprovalGrants> | undefined,
): readonly (string | undefined)[] =>
  grants === undefined ? [] : [grants.coordinator];

/** The browser network a digest binds; a change that names none digests as before it existed. */
export const browserNetworkDigestPart = (
  browserNetwork: ProjectGuard["browserNetwork"] | undefined,
): readonly string[] =>
  browserNetwork === undefined ? [] : [`browserNetwork:${browserNetwork}`];

/** The exact change a preview shows and its confirmation must repeat: the grants and browser network it would leave, so its full result confirms itself. */
export const projectGuardInputDigest = (
  actorId: string,
  parameters: ProjectGuardPreviewParameters,
  current: Pick<ProjectGuard, "approvalGrants" | "browserNetwork">,
): string =>
  sha256(
    JSON.stringify([
      "maia.session-guard/change/v1",
      actorId,
      parameters.commandId,
      parameters.projectId,
      parameters.expectedRevision,
      parameters.limits.maxDepth,
      parameters.limits.maxLiveChildren,
      parameters.limits.maxMessagesPerMinute,
      parameters.limits.maxLeasesPerSession,
      ...approvalGrantsDigestPart(
        movedApprovalGrants(current.approvalGrants, parameters.approvalGrants),
      ),
      ...browserNetworkDigestPart(
        parameters.browserNetwork ?? current.browserNetwork,
      ),
    ]),
  );

const staleRevision = () =>
  makeNodeRuntimeError(
    "storage_conflict",
    "The Project guards changed since the expected revision.",
    true,
  );

const previewRoom = (database: DatabaseSync, recordedAt: string): void => {
  database
    .prepare("DELETE FROM project_guard_previews WHERE expires_at <= ?")
    .run(recordedAt);
  const rows = database
    .prepare("SELECT 1 FROM project_guard_previews LIMIT ?")
    .all(MAXIMUM_PREVIEWS);
  if (rows.length >= MAXIMUM_PREVIEWS)
    throw makeNodeRuntimeError(
      "saturated",
      "Too many Project guard previews are open.",
      true,
    );
};

const expiryOf = (recordedAt: string): string =>
  DateTime.formatIso(
    DateTime.add(DateTime.makeUnsafe(recordedAt), {
      seconds: PREVIEW_TTL_SECONDS,
    }),
  );

const storePreview = (
  database: DatabaseSync,
  row: {
    readonly actorId: string;
    readonly commandId: string;
    readonly expiresAt: string;
    readonly inputDigest: string;
    readonly projectId: string;
    readonly proof: string;
  },
): void => {
  database
    .prepare(
      `INSERT INTO project_guard_previews(
         proof_digest, input_digest, actor_id, command_id, project_id, expires_at
       ) VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .run(
      sha256(row.proof),
      row.inputDigest,
      row.actorId,
      row.commandId,
      row.projectId,
      row.expiresAt,
    );
};

const requireCurrent = (
  database: DatabaseSync,
  parameters: ProjectGuardPreviewParameters,
) => {
  const current = readProjectGuard(database, parameters.projectId);
  if (current.revision !== parameters.expectedRevision) throw staleRevision();
  return current;
};

/**
 * Shows the Project's current guard beside the proposed limits and issues a
 * one-time proof bound to that exact change, its actor and its command.
 */
const issuedProof = ({
  actorId,
  current,
  parameters,
  recordedAt,
}: {
  readonly actorId: string;
  readonly current: ProjectGuard;
  readonly parameters: ProjectGuardPreviewParameters;
  readonly recordedAt: string;
}) => ({
  actorId,
  commandId: parameters.commandId,
  expiresAt: expiryOf(recordedAt),
  inputDigest: projectGuardInputDigest(actorId, parameters, current),
  projectId: parameters.projectId,
  proof: randomBytes(32).toString("base64url"),
});

type PreviewInput = {
  readonly actorId: string;
  readonly parameters: ProjectGuardPreviewParameters;
};

export const previewProjectGuard = (
  database: DatabaseSync,
  input: PreviewInput,
  recordedAt: string,
): ProjectGuardPreviewResult => {
  const { actorId } = input;
  const parameters = projectGuardPreviewParametersSchema.parse(
    input.parameters,
  );
  const current = requireCurrent(database, parameters);
  previewRoom(database, recordedAt);
  const issued = issuedProof({ actorId, current, parameters, recordedAt });
  storePreview(database, issued);
  return projectGuardPreviewResultSchema.parse({
    ...parameters,
    ...issued,
    approvalGrants: movedApprovalGrants(
      current.approvalGrants,
      parameters.approvalGrants,
    ),
    browserNetwork: parameters.browserNetwork ?? current.browserNetwork,
    current,
    issuedAt: recordedAt,
    method: "project.guard.preview",
  });
};

const previewRowSchema = Schema.Struct({
  actorId: Schema.String,
  commandId: Schema.String,
  expiresAt: Schema.String,
  inputDigest: Schema.String,
  projectId: Schema.String,
});

const invalidConfirmation = () =>
  makeNodeRuntimeError(
    "storage_conflict",
    "The Project guard preview is unknown, used, expired or for another change.",
  );

const readPreview = (database: DatabaseSync, proofDigest: string) => {
  const row = database
    .prepare(
      `SELECT actor_id AS actorId, command_id AS commandId,
         expires_at AS expiresAt, input_digest AS inputDigest,
         project_id AS projectId
       FROM project_guard_previews WHERE proof_digest = ?`,
    )
    .get(proofDigest);
  if (row === undefined) throw invalidConfirmation();
  return Schema.decodeUnknownSync(previewRowSchema)(row);
};

/**
 * Consumes the preview a confirmation names, inside the confirmation's
 * transaction: an unknown, reused, expired or different change fails.
 */
export const consumeProjectGuardPreview = (
  database: DatabaseSync,
  input: {
    readonly actorId: string;
    readonly parameters: ProjectGuardConfirmParameters;
  },
  recordedAt: string,
): void => {
  const { actorId, parameters } = input;
  const proofDigest = sha256(parameters.proof);
  const preview = readPreview(database, proofDigest);
  const expected = projectGuardInputDigest(
    actorId,
    parameters,
    readProjectGuard(database, parameters.projectId),
  );
  if (
    preview.expiresAt <= recordedAt ||
    preview.actorId !== actorId ||
    preview.commandId !== parameters.commandId ||
    preview.projectId !== parameters.projectId ||
    preview.inputDigest !== expected ||
    parameters.inputDigest !== expected
  )
    throw invalidConfirmation();
  database
    .prepare("DELETE FROM project_guard_previews WHERE proof_digest = ?")
    .run(proofDigest);
};
