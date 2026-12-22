import { createHash } from "node:crypto";

import {
  TEAM_WORKSPACE_BOOTSTRAP_APPLY_METHOD,
  TEAM_WORKSPACE_BOOTSTRAP_SCHEMA_VERSION,
  type TeamWorkspaceBootstrapApplyParameters,
} from "@maiaos/protocol";
import { Effect } from "effect";
import * as SecureRandom from "effect/crypto/SecureRandom";

export type ReservedIdentities = {
  readonly clientId: string;
  readonly deviceId: string;
  readonly nodeId: string;
  readonly teamWorkspaceId: string;
  readonly userId: string;
};

export type BootstrapBinding = ReservedIdentities & {
  readonly commandId: string;
  readonly nodeEpoch: string;
  readonly ownerDisplayName: string;
  readonly workspaceName: string;
};

export type ConfirmationRecord = {
  readonly commandId: string;
  readonly inputDigest: string;
  readonly nodeEpoch: string;
  readonly previewId: string;
};

const DIGEST_PREFIX = "sha256:";

export const bootstrapDigest = (binding: BootstrapBinding): string =>
  `${DIGEST_PREFIX}${createHash("sha256")
    .update(
      JSON.stringify({
        clientId: binding.clientId,
        commandId: binding.commandId,
        deviceId: binding.deviceId,
        expectedBootstrapRevision: "0",
        method: TEAM_WORKSPACE_BOOTSTRAP_APPLY_METHOD,
        nodeEpoch: binding.nodeEpoch,
        nodeId: binding.nodeId,
        ownerDisplayName: binding.ownerDisplayName,
        schemaVersion: TEAM_WORKSPACE_BOOTSTRAP_SCHEMA_VERSION,
        teamWorkspaceId: binding.teamWorkspaceId,
        userId: binding.userId,
        workspaceName: binding.workspaceName,
      }),
      "utf8",
    )
    .digest("hex")}`;

export type ApplyRequest = Pick<
  TeamWorkspaceBootstrapApplyParameters,
  | "commandId"
  | "inputDigest"
  | "ownerDisplayName"
  | "previewId"
  | "workspaceName"
>;

export const applyRequestDigest = (request: ApplyRequest): string =>
  createHash("sha256")
    .update(
      JSON.stringify({
        commandId: request.commandId,
        expectedBootstrapRevision: "0",
        inputDigest: request.inputDigest,
        method: TEAM_WORKSPACE_BOOTSTRAP_APPLY_METHOD,
        ownerDisplayName: request.ownerDisplayName,
        previewId: request.previewId,
        schemaVersion: TEAM_WORKSPACE_BOOTSTRAP_SCHEMA_VERSION,
        workspaceName: request.workspaceName,
      }),
      "utf8",
    )
    .digest("hex");

const newIdentifier = (prefix: string) =>
  Effect.gen(function* () {
    const crypto = yield* SecureRandom.SecureRandom;
    const uuid = yield* Effect.orDie(crypto.uuidV4());
    return `${prefix}_${uuid.replaceAll("-", "")}`;
  });

export const reserveIdentities = Effect.gen(function* () {
  const clientId = yield* newIdentifier("client");
  const deviceId = yield* newIdentifier("device");
  const nodeId = yield* newIdentifier("node");
  const teamWorkspaceId = yield* newIdentifier("team_workspace");
  const userId = yield* newIdentifier("user");
  return { clientId, deviceId, nodeId, teamWorkspaceId, userId };
});

export const reservePreviewId = newIdentifier("preview");
