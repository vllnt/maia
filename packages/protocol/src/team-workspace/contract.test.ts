import { describe, expect, it } from "vitest";

import {
  TEAM_WORKSPACE_BOOTSTRAP_SCHEMA_VERSION,
  TEAM_WORKSPACE_IDENTITY_MEMBERSHIP_SCHEMA_VERSION,
  teamWorkspaceBootstrapApplyParametersSchema,
  teamWorkspaceBootstrapApplyResultSchema,
  teamWorkspaceBootstrapPreviewParametersSchema,
  teamWorkspaceBootstrapPreviewResultSchema,
  teamWorkspaceIdentityMembershipScopeSchema,
  teamWorkspaceIdentitySchema,
  teamWorkspaceUserMembershipSchema,
} from "./contract.js";

const schemaVersion = TEAM_WORKSPACE_IDENTITY_MEMBERSHIP_SCHEMA_VERSION;

const scope = {
  activeContext: {
    clientId: "client_01",
    contextRevision: "7",
    schemaVersion,
    sourcePolicyRevision: "5",
    teamWorkspaceId: "team_workspace_01",
    userId: "user_01",
  },
  clientRegistration: {
    clientId: "client_01",
    deviceId: "device_01",
    lastAuthorizationRevision: "4",
    revision: "3",
    schemaVersion,
    state: "active",
  },
  device: {
    credentialRevision: "2",
    deviceId: "device_01",
    expiresAt: "2027-01-01T00:00:00.000Z",
    schemaVersion,
    state: "active",
    userId: "user_01",
  },
  deviceMembership: {
    deviceId: "device_01",
    revision: "6",
    schemaVersion,
    state: "active",
    teamWorkspaceId: "team_workspace_01",
    userId: "user_01",
  },
  nodeId: "node_01",
  schemaVersion,
  user: {
    identityRevision: "2",
    schemaVersion,
    state: "active",
    userId: "user_01",
  },
  userMembership: {
    grantSetRevision: "8",
    membershipRevision: "6",
    role: "member",
    schemaVersion,
    state: "active",
    teamWorkspaceId: "team_workspace_01",
    userId: "user_01",
  },
  workspace: {
    kind: "team-workspace",
    policyRevision: "5",
    revision: "9",
    schemaVersion,
    state: "active",
    teamWorkspaceId: "team_workspace_01",
  },
} as const;

const bootstrapSchemaVersion = TEAM_WORKSPACE_BOOTSTRAP_SCHEMA_VERSION;
const inputDigest = `sha256:${"a".repeat(64)}`;
const bootstrapIntent = {
  commandId: "command_01",
  expectedBootstrapRevision: "0",
  ownerDisplayName: "Ada",
  schemaVersion: bootstrapSchemaVersion,
  workspaceName: "Ada's Workspace",
} as const;
const bootstrapPreview = {
  authoritySource: "local-os-profile-owner",
  clientId: "client_01",
  commandId: bootstrapIntent.commandId,
  deviceId: "device_01",
  expectedBootstrapRevision: "0",
  expiresAt: "2026-08-09T20:02:00.000Z",
  inputDigest,
  issuedAt: "2026-08-09T20:00:00.000Z",
  method: "team-workspace.bootstrap.preview",
  nodeEpoch: "epoch_01",
  nodeId: "node_01",
  previewId: "preview_01",
  releaseQualified: false,
  role: "owner",
  schemaVersion: bootstrapSchemaVersion,
  teamWorkspaceId: "team_workspace_01",
  userId: "user_01",
} as const;
const bootstrapApplyResult = {
  authoritySource: "local-os-profile-owner",
  bootstrapRevision: "1",
  clientId: bootstrapPreview.clientId,
  commandId: bootstrapIntent.commandId,
  delivery: "new",
  deviceId: bootstrapPreview.deviceId,
  inputDigest,
  method: "team-workspace.bootstrap.apply",
  nodeId: bootstrapPreview.nodeId,
  previewId: bootstrapPreview.previewId,
  receipt: {
    actorId: bootstrapPreview.userId,
    aggregateRevision: "1",
    commandId: bootstrapIntent.commandId,
    createdAt: "2026-08-09T20:00:30.000Z",
    eventCursor: "1",
    method: "team-workspace.bootstrap.apply",
    receiptId: "receipt_01",
    schemaVersion: 1,
    state: "succeeded",
    target: {
      id: bootstrapPreview.nodeId,
      type: "control-node-bootstrap",
    },
    updatedAt: "2026-08-09T20:00:30.000Z",
  },
  releaseQualified: false,
  role: "owner",
  schemaVersion: bootstrapSchemaVersion,
  teamWorkspaceId: bootstrapPreview.teamWorkspaceId,
  userId: bootstrapPreview.userId,
} as const;

describe("team Workspace first-owner bootstrap prototype", () => {
  it("accepts the exact preview and apply contract shapes", () => {
    expect(
      teamWorkspaceBootstrapPreviewParametersSchema.parse(bootstrapIntent),
    ).toEqual(bootstrapIntent);
    expect(
      teamWorkspaceBootstrapPreviewResultSchema.parse(bootstrapPreview),
    ).toEqual(bootstrapPreview);
    expect(
      teamWorkspaceBootstrapApplyParametersSchema.parse({
        ...bootstrapIntent,
        inputDigest,
        previewId: bootstrapPreview.previewId,
      }),
    ).toEqual({
      ...bootstrapIntent,
      inputDigest,
      previewId: bootstrapPreview.previewId,
    });
    expect(
      teamWorkspaceBootstrapApplyResultSchema.parse(bootstrapApplyResult),
    ).toEqual(bootstrapApplyResult);
  });

  it("rejects caller authority fields and malformed bootstrap bindings", () => {
    const rejectedParameters = [
      { ...bootstrapIntent, userId: "user_chosen_by_caller" },
      { ...bootstrapIntent, role: "owner" },
      { ...bootstrapIntent, authoritySource: "bearer" },
      { ...bootstrapIntent, ownerDisplayName: " Ada" },
      { ...bootstrapIntent, workspaceName: "Ada\u0000Workspace" },
      {
        ...bootstrapIntent,
        inputDigest: `sha256:${"A".repeat(64)}`,
        previewId: bootstrapPreview.previewId,
      },
      {
        ...bootstrapIntent,
        inputDigest,
        previewId: bootstrapPreview.previewId,
        proof: "A".repeat(43),
      },
    ];

    expect(
      teamWorkspaceBootstrapPreviewParametersSchema.safeParse({
        ...bootstrapIntent,
        proof: "A".repeat(43),
      }).success,
    ).toBe(false);
    expect(
      teamWorkspaceBootstrapPreviewResultSchema.safeParse({
        ...bootstrapPreview,
        proof: "A".repeat(43),
      }).success,
    ).toBe(false);
    rejectedParameters.slice(0, 5).forEach((parameters) => {
      expect(
        teamWorkspaceBootstrapPreviewParametersSchema.safeParse(parameters)
          .success,
      ).toBe(false);
    });
    rejectedParameters.slice(5).forEach((parameters) => {
      expect(
        teamWorkspaceBootstrapApplyParametersSchema.safeParse(parameters)
          .success,
      ).toBe(false);
    });
  });

  it("rejects apply results that do not match the first owner receipt", () => {
    const invalidResults = [
      {
        ...bootstrapApplyResult,
        receipt: {
          ...bootstrapApplyResult.receipt,
          actorId: "user_02",
        },
      },
      {
        ...bootstrapApplyResult,
        receipt: {
          ...bootstrapApplyResult.receipt,
          commandId: "command_02",
        },
      },
      {
        ...bootstrapApplyResult,
        receipt: {
          ...bootstrapApplyResult.receipt,
          target: {
            id: "node_02",
            type: "control-node-bootstrap",
          },
        },
      },
      { ...bootstrapApplyResult, role: "administrator" },
    ];

    invalidResults.forEach((result) => {
      expect(
        teamWorkspaceBootstrapApplyResultSchema.safeParse(result).success,
      ).toBe(false);
    });
  });
});

describe("team Workspace identity and membership prototype", () => {
  it("accepts one exact, versioned active-context authority scope", () => {
    expect(teamWorkspaceIdentityMembershipScopeSchema.parse(scope)).toEqual(
      scope,
    );

    (["owner", "administrator", "member", "viewer"] as const).forEach(
      (role) => {
        expect(
          teamWorkspaceUserMembershipSchema.parse({
            ...scope.userMembership,
            role,
          }).role,
        ).toBe(role);
      },
    );
  });

  it("rejects legacy execution Workspace and repository-membership shapes", () => {
    expect(
      teamWorkspaceIdentitySchema.safeParse({
        createdAt: "2026-08-09T20:00:00.000Z",
        id: "workspace_01",
        kind: "local-main",
        name: "main",
        projectId: "project_01",
        revision: "1",
        schemaVersion: 1,
        state: "ready",
        updatedAt: "2026-08-09T20:00:00.000Z",
      }).success,
    ).toBe(false);
    expect(
      teamWorkspaceUserMembershipSchema.safeParse({
        projectId: "project_01",
        repositoryId: "repository_01",
        workspaceId: "workspace_01",
      }).success,
    ).toBe(false);
  });

  it("rejects cross-scope User, Device, client, Workspace, and policy IDs", () => {
    const invalidScopes = [
      {
        ...scope,
        device: { ...scope.device, userId: "user_02" },
      },
      {
        ...scope,
        clientRegistration: {
          ...scope.clientRegistration,
          deviceId: "device_02",
        },
      },
      {
        ...scope,
        userMembership: {
          ...scope.userMembership,
          teamWorkspaceId: "team_workspace_02",
        },
      },
      {
        ...scope,
        deviceMembership: {
          ...scope.deviceMembership,
          deviceId: "device_02",
        },
      },
      {
        ...scope,
        activeContext: {
          ...scope.activeContext,
          clientId: "client_02",
        },
      },
      {
        ...scope,
        activeContext: {
          ...scope.activeContext,
          sourcePolicyRevision: "4",
        },
      },
    ];

    invalidScopes.forEach((invalidScope) => {
      expect(
        teamWorkspaceIdentityMembershipScopeSchema.safeParse(invalidScope)
          .success,
      ).toBe(false);
    });
  });

  it("fails closed when authority evidence is missing or unnormalized", () => {
    const requiredEvidence = [
      "activeContext",
      "clientRegistration",
      "device",
      "deviceMembership",
      "nodeId",
      "user",
      "userMembership",
      "workspace",
    ] as const;

    requiredEvidence.forEach((field) => {
      const incomplete = Object.fromEntries(
        Object.entries(scope).filter(([key]) => key !== field),
      );
      expect(
        teamWorkspaceIdentityMembershipScopeSchema.safeParse(incomplete)
          .success,
      ).toBe(false);
    });

    expect(
      teamWorkspaceIdentityMembershipScopeSchema.safeParse({
        ...scope,
        user: { ...scope.user, userId: " user_01 " },
      }).success,
    ).toBe(false);
    expect(
      teamWorkspaceIdentityMembershipScopeSchema.safeParse({
        ...scope,
        userMembership: { ...scope.userMembership, membershipRevision: "0" },
      }).success,
    ).toBe(false);
    expect(
      teamWorkspaceIdentityMembershipScopeSchema.safeParse({
        ...scope,
        userMembership: { ...scope.userMembership, role: "operator" },
      }).success,
    ).toBe(false);
    expect(
      teamWorkspaceIdentityMembershipScopeSchema.safeParse({
        ...scope,
        userMemberships: [scope.userMembership],
      }).success,
    ).toBe(false);
  });
});
