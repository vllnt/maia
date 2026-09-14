import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

import { Schema } from "effect";

import {
  teamWorkspaceBootstrapApplyParametersEffectSchema,
  teamWorkspaceBootstrapPreviewResultEffectSchema,
  teamWorkspaceIdentityMembershipScopeEffectSchema,
} from "../../../../packages/protocol/dist/team-workspace/effect-schema.js";

const strict = { onExcessProperty: "error", reportInput: false } as const;
export const preparedSchema = Schema.Struct({
  intent: teamWorkspaceBootstrapApplyParametersEffectSchema,
  preview: teamWorkspaceBootstrapPreviewResultEffectSchema,
});
export const decodePrepared = Schema.decodeUnknownSync(preparedSchema, strict);
type Prepared = typeof preparedSchema.Type;

export const bootstrapDigest = ({ intent, preview: p }: Prepared): string => {
  const canonical = {
    clientId: p.clientId,
    commandId: intent.commandId,
    deviceId: p.deviceId,
    expectedBootstrapRevision: intent.expectedBootstrapRevision,
    method: "team-workspace.bootstrap.apply",
    nodeEpoch: p.nodeEpoch,
    nodeId: p.nodeId,
    ownerDisplayName: intent.ownerDisplayName,
    previewId: p.previewId,
    schemaVersion: intent.schemaVersion,
    teamWorkspaceId: p.teamWorkspaceId,
    userId: p.userId,
    workspaceName: intent.workspaceName,
  };
  return `sha256:${createHash("sha256").update(JSON.stringify(canonical), "utf8").digest("hex")}`;
};
export const validPrepared = (prepared: Prepared): boolean => {
  const { intent, preview: p } = prepared;
  return (
    intent.commandId === p.commandId &&
    intent.previewId === p.previewId &&
    intent.inputDigest === p.inputDigest &&
    bootstrapDigest(prepared) === p.inputDigest &&
    Date.parse(p.expiresAt) - Date.parse(p.issuedAt) === 120_000 &&
    new Set([
      p.clientId,
      p.deviceId,
      p.nodeId,
      p.previewId,
      p.teamWorkspaceId,
      p.userId,
    ]).size === 6
  );
};

const active = { schemaVersion: 1, state: "active" } as const;
const activeContext = (p: Prepared["preview"]) => ({
  clientId: p.clientId,
  contextRevision: "1",
  schemaVersion: 1,
  sourcePolicyRevision: "1",
  teamWorkspaceId: p.teamWorkspaceId,
  userId: p.userId,
});
const deviceSnapshot = (p: Prepared["preview"], deviceExpiresAt: string) => ({
  clientRegistration: {
    ...active,
    clientId: p.clientId,
    deviceId: p.deviceId,
    lastAuthorizationRevision: "1",
    revision: "1",
  },
  device: {
    ...active,
    credentialRevision: "1",
    deviceId: p.deviceId,
    expiresAt: deviceExpiresAt,
    userId: p.userId,
  },
});
const workspaceSnapshot = (p: Prepared["preview"]) => ({
  ...active,
  kind: "team-workspace",
  policyRevision: "1",
  revision: "1",
  teamWorkspaceId: p.teamWorkspaceId,
});
export const identitySnapshot = (
  prepared: Prepared,
  deviceExpiresAt: string,
) => {
  const p = prepared.preview;
  return {
    ...deviceSnapshot(p, deviceExpiresAt),
    activeContext: activeContext(p),
    deviceMembership: {
      ...active,
      deviceId: p.deviceId,
      revision: "1",
      teamWorkspaceId: p.teamWorkspaceId,
      userId: p.userId,
    },
    nodeId: p.nodeId,
    schemaVersion: 1,
    user: { ...active, identityRevision: "1", userId: p.userId },
    userMembership: {
      ...active,
      grantSetRevision: "1",
      membershipRevision: "1",
      role: "owner",
      teamWorkspaceId: p.teamWorkspaceId,
      userId: p.userId,
    },
    workspace: workspaceSnapshot(p),
  };
};
const recordSchema = Schema.Struct({
  bootstrapRevision: Schema.Literal("1"),
  committedAt: teamWorkspaceBootstrapPreviewResultEffectSchema.fields.issuedAt,
  identity: teamWorkspaceIdentityMembershipScopeEffectSchema,
  kind: Schema.Literal("internal-bootstrap-commit"),
  prepared: preparedSchema,
  profileOwnerBinding: Schema.String.check(Schema.isLengthBetween(1, 4096)),
  schemaVersion: Schema.Literal(1),
}).check(
  Schema.makeFilter(
    (r) =>
      validPrepared(r.prepared) &&
      Number.isFinite(Date.parse(r.committedAt)) &&
      Date.parse(r.committedAt) >= Date.parse(r.prepared.preview.issuedAt) &&
      Date.parse(r.committedAt) < Date.parse(r.prepared.preview.expiresAt) &&
      Date.parse(r.identity.device.expiresAt) > Date.parse(r.committedAt) &&
      isDeepStrictEqual(
        r.identity,
        identitySnapshot(r.prepared, r.identity.device.expiresAt),
      ),
    {
      expected:
        "one exact initial bootstrap identity snapshot and internal commit",
    },
  ),
);
export const decodeCommitRecord = Schema.decodeUnknownSync(
  recordSchema,
  strict,
);
export type BootstrapCommitRecord = typeof recordSchema.Type;
