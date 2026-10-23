import {
  defineMaiaFeature,
  type MaiaFeatureOperationDescriptor,
  type MaiaOperationsFeature,
} from "../feature/descriptor/index.js";

export const TEAM_WORKSPACE_FEATURE_OPERATIONS = [
  {
    method: "team-workspace.bootstrap.preview",
    nodeHandler: "teamWorkspace",
    policy: {
      confirmation: "none",
      effectClass: "none",
      idempotency: "command-id",
      ownReceipt: false,
      receipt: "none",
      releaseQualified: false,
      revisionGuard: true,
      risk: "reversible",
    },
    primitives: ["preview"],
    projections: {
      cli: true,
      coordinator: false,
      desktop: false,
      mobile: false,
      voice: false,
    },
    sdk: {
      client: "local-node",
      operation: "previewTeamWorkspaceBootstrap",
    },
  },
  {
    method: "team-workspace.bootstrap.apply",
    nodeHandler: "teamWorkspace",
    policy: {
      confirmation: "trusted-client-required",
      effectClass: "native-idempotent",
      idempotency: "command-id",
      ownReceipt: true,
      receipt: "required",
      releaseQualified: false,
      revisionGuard: true,
      risk: "consequential",
    },
    primitives: ["confirmation", "receipt"],
    projections: {
      cli: true,
      coordinator: false,
      desktop: false,
      mobile: false,
      voice: false,
    },
    sdk: { client: "local-node", operation: "applyTeamWorkspaceBootstrap" },
  },
] as const satisfies readonly MaiaFeatureOperationDescriptor[];

export const TEAM_WORKSPACE_FEATURE: MaiaOperationsFeature<
  "team-workspace",
  typeof TEAM_WORKSPACE_FEATURE_OPERATIONS
> = defineMaiaFeature({
  contributions: { routines: [], rules: [], schedules: [], skills: [] },
  id: "team-workspace",
  operations: TEAM_WORKSPACE_FEATURE_OPERATIONS,
  schemaVersion: "maia.feature/team-workspace/v1",
});
