import * as Schema from "effect/Schema";

import { aggregateRevisionEffectSchema } from "../aggregate/revision-effect-schema.js";
import { commandReceiptEffectSchema } from "../command-receipt/effect-schema.js";
import { protocolIdentifierEffectSchema } from "../envelope/envelope-effect-schema.js";
import { recordedAtEffectSchema } from "../temporal/recorded-at.js";

export const TEAM_WORKSPACE_IDENTITY_MEMBERSHIP_SCHEMA_VERSION = 1;
export const TEAM_WORKSPACE_BOOTSTRAP_SCHEMA_VERSION = 1;

const persistedRevisionEffectSchema = aggregateRevisionEffectSchema.check(
  Schema.isPattern(/^[1-9]\d*$/u),
);

const activeStateEffectSchema = Schema.Literal("active");

export const teamWorkspaceUserIdentityEffectSchema = Schema.Struct({
  identityRevision: persistedRevisionEffectSchema,
  schemaVersion: Schema.Literal(
    TEAM_WORKSPACE_IDENTITY_MEMBERSHIP_SCHEMA_VERSION,
  ),
  state: activeStateEffectSchema,
  userId: protocolIdentifierEffectSchema,
});

export const teamWorkspaceDeviceIdentityEffectSchema = Schema.Struct({
  credentialRevision: persistedRevisionEffectSchema,
  deviceId: protocolIdentifierEffectSchema,
  expiresAt: recordedAtEffectSchema,
  schemaVersion: Schema.Literal(
    TEAM_WORKSPACE_IDENTITY_MEMBERSHIP_SCHEMA_VERSION,
  ),
  state: activeStateEffectSchema,
  userId: protocolIdentifierEffectSchema,
});

export const teamWorkspaceClientRegistrationEffectSchema = Schema.Struct({
  clientId: protocolIdentifierEffectSchema,
  deviceId: protocolIdentifierEffectSchema,
  lastAuthorizationRevision: persistedRevisionEffectSchema,
  revision: persistedRevisionEffectSchema,
  schemaVersion: Schema.Literal(
    TEAM_WORKSPACE_IDENTITY_MEMBERSHIP_SCHEMA_VERSION,
  ),
  state: activeStateEffectSchema,
});

export const teamWorkspaceIdentityEffectSchema = Schema.Struct({
  kind: Schema.Literal("team-workspace"),
  policyRevision: persistedRevisionEffectSchema,
  revision: persistedRevisionEffectSchema,
  schemaVersion: Schema.Literal(
    TEAM_WORKSPACE_IDENTITY_MEMBERSHIP_SCHEMA_VERSION,
  ),
  state: activeStateEffectSchema,
  teamWorkspaceId: protocolIdentifierEffectSchema,
});

export const teamWorkspaceUserMembershipEffectSchema = Schema.Struct({
  grantSetRevision: persistedRevisionEffectSchema,
  membershipRevision: persistedRevisionEffectSchema,
  role: Schema.Literals(["owner", "administrator", "member", "viewer"]),
  schemaVersion: Schema.Literal(
    TEAM_WORKSPACE_IDENTITY_MEMBERSHIP_SCHEMA_VERSION,
  ),
  state: activeStateEffectSchema,
  teamWorkspaceId: protocolIdentifierEffectSchema,
  userId: protocolIdentifierEffectSchema,
});

export const teamWorkspaceDeviceMembershipEffectSchema = Schema.Struct({
  deviceId: protocolIdentifierEffectSchema,
  revision: persistedRevisionEffectSchema,
  schemaVersion: Schema.Literal(
    TEAM_WORKSPACE_IDENTITY_MEMBERSHIP_SCHEMA_VERSION,
  ),
  state: activeStateEffectSchema,
  teamWorkspaceId: protocolIdentifierEffectSchema,
  userId: protocolIdentifierEffectSchema,
});

export const teamWorkspaceActiveContextEffectSchema = Schema.Struct({
  clientId: protocolIdentifierEffectSchema,
  contextRevision: persistedRevisionEffectSchema,
  schemaVersion: Schema.Literal(
    TEAM_WORKSPACE_IDENTITY_MEMBERSHIP_SCHEMA_VERSION,
  ),
  sourcePolicyRevision: persistedRevisionEffectSchema,
  teamWorkspaceId: protocolIdentifierEffectSchema,
  userId: protocolIdentifierEffectSchema,
});

const teamWorkspaceIdentityMembershipScopeStructEffectSchema = Schema.Struct({
  activeContext: teamWorkspaceActiveContextEffectSchema,
  clientRegistration: teamWorkspaceClientRegistrationEffectSchema,
  device: teamWorkspaceDeviceIdentityEffectSchema,
  deviceMembership: teamWorkspaceDeviceMembershipEffectSchema,
  nodeId: protocolIdentifierEffectSchema,
  schemaVersion: Schema.Literal(
    TEAM_WORKSPACE_IDENTITY_MEMBERSHIP_SCHEMA_VERSION,
  ),
  user: teamWorkspaceUserIdentityEffectSchema,
  userMembership: teamWorkspaceUserMembershipEffectSchema,
  workspace: teamWorkspaceIdentityEffectSchema,
});

type TeamWorkspaceIdentityMembershipScopeValue =
  typeof teamWorkspaceIdentityMembershipScopeStructEffectSchema.Type;

const scopeIdentitiesAreConsistent = (
  value: TeamWorkspaceIdentityMembershipScopeValue,
): boolean =>
  value.device.userId === value.user.userId &&
  value.clientRegistration.deviceId === value.device.deviceId &&
  value.userMembership.userId === value.user.userId &&
  value.userMembership.teamWorkspaceId === value.workspace.teamWorkspaceId &&
  value.deviceMembership.userId === value.user.userId &&
  value.deviceMembership.deviceId === value.device.deviceId &&
  value.deviceMembership.teamWorkspaceId === value.workspace.teamWorkspaceId &&
  value.activeContext.userId === value.user.userId &&
  value.activeContext.clientId === value.clientRegistration.clientId &&
  value.activeContext.teamWorkspaceId === value.workspace.teamWorkspaceId &&
  value.activeContext.sourcePolicyRevision === value.workspace.policyRevision;

export const teamWorkspaceIdentityMembershipScopeEffectSchema =
  teamWorkspaceIdentityMembershipScopeStructEffectSchema.check(
    Schema.makeFilter(scopeIdentitiesAreConsistent, {
      expected:
        "one exact active User, Device, client, team Workspace, membership, and context scope",
    }),
  );

const bootstrapNameEffectSchema = Schema.String.check(
  Schema.isLengthBetween(1, 160),
  Schema.isPattern(/^[^\p{Cc}]+$/u),
  Schema.makeFilter(
    (value) =>
      value === value.normalize("NFC") &&
      value === value.trim() &&
      new TextEncoder().encode(value).byteLength <= 160,
    {
      expected:
        "NFC text without control or edge whitespace encoded within 160 UTF-8 bytes",
    },
  ),
);
const bootstrapInputDigestEffectSchema = Schema.String.check(
  Schema.isPattern(/^sha256:[a-f0-9]{64}$/u),
);
const bootstrapIntentFields = {
  commandId: protocolIdentifierEffectSchema,
  expectedBootstrapRevision: Schema.Literal("0"),
  ownerDisplayName: bootstrapNameEffectSchema,
  schemaVersion: Schema.Literal(TEAM_WORKSPACE_BOOTSTRAP_SCHEMA_VERSION),
  workspaceName: bootstrapNameEffectSchema,
};
const bootstrapReservedIdentityFields = {
  clientId: protocolIdentifierEffectSchema,
  deviceId: protocolIdentifierEffectSchema,
  nodeId: protocolIdentifierEffectSchema,
  teamWorkspaceId: protocolIdentifierEffectSchema,
  userId: protocolIdentifierEffectSchema,
};

export const teamWorkspaceBootstrapPreviewParametersEffectSchema =
  Schema.Struct(bootstrapIntentFields);

export const teamWorkspaceBootstrapApplyParametersEffectSchema = Schema.Struct({
  ...bootstrapIntentFields,
  inputDigest: bootstrapInputDigestEffectSchema,
  previewId: protocolIdentifierEffectSchema,
});

export const teamWorkspaceBootstrapPreviewResultEffectSchema = Schema.Struct({
  ...bootstrapReservedIdentityFields,
  authoritySource: Schema.Literal("local-os-profile-owner"),
  commandId: protocolIdentifierEffectSchema,
  expectedBootstrapRevision: Schema.Literal("0"),
  expiresAt: recordedAtEffectSchema,
  inputDigest: bootstrapInputDigestEffectSchema,
  issuedAt: recordedAtEffectSchema,
  method: Schema.Literal("team-workspace.bootstrap.preview"),
  nodeEpoch: protocolIdentifierEffectSchema,
  previewId: protocolIdentifierEffectSchema,
  releaseQualified: Schema.Literal(false),
  role: Schema.Literal("owner"),
  schemaVersion: Schema.Literal(TEAM_WORKSPACE_BOOTSTRAP_SCHEMA_VERSION),
});

const teamWorkspaceBootstrapApplyResultStructEffectSchema = Schema.Struct({
  ...bootstrapReservedIdentityFields,
  authoritySource: Schema.Literal("local-os-profile-owner"),
  bootstrapRevision: Schema.Literal("1"),
  commandId: protocolIdentifierEffectSchema,
  delivery: Schema.Literals(["new", "duplicate"]),
  inputDigest: bootstrapInputDigestEffectSchema,
  method: Schema.Literal("team-workspace.bootstrap.apply"),
  previewId: protocolIdentifierEffectSchema,
  receipt: commandReceiptEffectSchema,
  releaseQualified: Schema.Literal(false),
  role: Schema.Literal("owner"),
  schemaVersion: Schema.Literal(TEAM_WORKSPACE_BOOTSTRAP_SCHEMA_VERSION),
});

type TeamWorkspaceBootstrapApplyResultValue =
  typeof teamWorkspaceBootstrapApplyResultStructEffectSchema.Type;

const bootstrapApplyReceiptIsConsistent = (
  value: TeamWorkspaceBootstrapApplyResultValue,
): boolean =>
  value.receipt.actorId === value.userId &&
  value.receipt.aggregateRevision === value.bootstrapRevision &&
  value.receipt.commandId === value.commandId &&
  value.receipt.method === value.method &&
  value.receipt.target.id === value.nodeId &&
  value.receipt.target.type === "control-node-bootstrap";

export const teamWorkspaceBootstrapApplyResultEffectSchema =
  teamWorkspaceBootstrapApplyResultStructEffectSchema.check(
    Schema.makeFilter(bootstrapApplyReceiptIsConsistent, {
      expected:
        "one first-owner bootstrap result matching its exact Control Node receipt",
    }),
  );
