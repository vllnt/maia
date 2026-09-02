import type { InferRuntimeSchema } from "../runtime-schema.js";
import { makeEffectRuntimeSchema } from "../runtime-schema-effect.js";

import {
  projectEffectSchema,
  projectListParametersEffectSchema,
  projectListResultEffectSchema,
  projectRegisterParametersEffectSchema,
  projectRegisterResultEffectSchema,
  projectShowParametersEffectSchema,
  projectShowResultEffectSchema,
  repositoryEffectSchema,
  workspaceCheckoutEffectSchema,
  workspaceContextEffectSchema,
  workspaceContextShowParametersEffectSchema,
  workspaceContextShowResultEffectSchema,
  workspaceEffectSchema,
  workspaceListParametersEffectSchema,
  workspaceListResultEffectSchema,
  workspaceMembershipAttachParametersEffectSchema,
  workspaceMembershipAttachResultEffectSchema,
  workspaceMembershipEffectSchema,
  workspaceRepositoryAttachParametersEffectSchema,
  workspaceRepositoryAttachResultEffectSchema,
  workspaceSelectParametersEffectSchema,
  workspaceSelectResultEffectSchema,
  workspaceShowParametersEffectSchema,
  workspaceShowResultEffectSchema,
  workspaceSystemPromptInputEffectSchema,
  workspaceSystemPromptMemberEffectSchema,
} from "./effect-schema.js";

export const projectSchema = makeEffectRuntimeSchema(projectEffectSchema);
export type Project = InferRuntimeSchema<typeof projectSchema>;

export const repositorySchema = makeEffectRuntimeSchema(repositoryEffectSchema);
export type Repository = InferRuntimeSchema<typeof repositorySchema>;

export const workspaceSchema = makeEffectRuntimeSchema(workspaceEffectSchema);
export type Workspace = InferRuntimeSchema<typeof workspaceSchema>;

export const workspaceCheckoutSchema = makeEffectRuntimeSchema(
  workspaceCheckoutEffectSchema,
);
export type WorkspaceCheckout = InferRuntimeSchema<
  typeof workspaceCheckoutSchema
>;

export const workspaceMembershipSchema = makeEffectRuntimeSchema(
  workspaceMembershipEffectSchema,
);
export type WorkspaceMembership = InferRuntimeSchema<
  typeof workspaceMembershipSchema
>;

export const workspaceSystemPromptMemberSchema = makeEffectRuntimeSchema(
  workspaceSystemPromptMemberEffectSchema,
);
export type WorkspaceSystemPromptMember = InferRuntimeSchema<
  typeof workspaceSystemPromptMemberSchema
>;

export const workspaceSystemPromptInputSchema = makeEffectRuntimeSchema(
  workspaceSystemPromptInputEffectSchema,
);
export type WorkspaceSystemPromptInput = InferRuntimeSchema<
  typeof workspaceSystemPromptInputSchema
>;

export const workspaceContextSchema = makeEffectRuntimeSchema(
  workspaceContextEffectSchema,
);
export type WorkspaceContext = InferRuntimeSchema<
  typeof workspaceContextSchema
>;

export const projectRegisterParametersSchema = makeEffectRuntimeSchema(
  projectRegisterParametersEffectSchema,
);
export type ProjectRegisterParameters = InferRuntimeSchema<
  typeof projectRegisterParametersSchema
>;

export const projectListParametersSchema = makeEffectRuntimeSchema(
  projectListParametersEffectSchema,
);
export type ProjectListParameters = InferRuntimeSchema<
  typeof projectListParametersSchema
>;

export const projectShowParametersSchema = makeEffectRuntimeSchema(
  projectShowParametersEffectSchema,
);
export type ProjectShowParameters = InferRuntimeSchema<
  typeof projectShowParametersSchema
>;

export const workspaceContextShowParametersSchema = makeEffectRuntimeSchema(
  workspaceContextShowParametersEffectSchema,
);
export type WorkspaceContextShowParameters = InferRuntimeSchema<
  typeof workspaceContextShowParametersSchema
>;

export const workspaceListParametersSchema = makeEffectRuntimeSchema(
  workspaceListParametersEffectSchema,
);
export type WorkspaceListParameters = InferRuntimeSchema<
  typeof workspaceListParametersSchema
>;

export const workspaceShowParametersSchema = makeEffectRuntimeSchema(
  workspaceShowParametersEffectSchema,
);
export type WorkspaceShowParameters = InferRuntimeSchema<
  typeof workspaceShowParametersSchema
>;

export const workspaceMembershipAttachParametersSchema =
  makeEffectRuntimeSchema(workspaceMembershipAttachParametersEffectSchema);
export type WorkspaceMembershipAttachParameters = InferRuntimeSchema<
  typeof workspaceMembershipAttachParametersSchema
>;

export const workspaceSelectParametersSchema = makeEffectRuntimeSchema(
  workspaceSelectParametersEffectSchema,
);
export type WorkspaceSelectParameters = InferRuntimeSchema<
  typeof workspaceSelectParametersSchema
>;

export const workspaceRepositoryAttachParametersSchema =
  makeEffectRuntimeSchema(workspaceRepositoryAttachParametersEffectSchema);
export type WorkspaceRepositoryAttachParameters = InferRuntimeSchema<
  typeof workspaceRepositoryAttachParametersSchema
>;

export const projectRegisterResultSchema = makeEffectRuntimeSchema(
  projectRegisterResultEffectSchema,
);
export type ProjectRegisterResult = InferRuntimeSchema<
  typeof projectRegisterResultSchema
>;

export const projectListResultSchema = makeEffectRuntimeSchema(
  projectListResultEffectSchema,
);
export type ProjectListResult = InferRuntimeSchema<
  typeof projectListResultSchema
>;

export const projectShowResultSchema = makeEffectRuntimeSchema(
  projectShowResultEffectSchema,
);
export type ProjectShowResult = InferRuntimeSchema<
  typeof projectShowResultSchema
>;

export const workspaceContextShowResultSchema = makeEffectRuntimeSchema(
  workspaceContextShowResultEffectSchema,
);
export type WorkspaceContextShowResult = InferRuntimeSchema<
  typeof workspaceContextShowResultSchema
>;

export const workspaceListResultSchema = makeEffectRuntimeSchema(
  workspaceListResultEffectSchema,
);
export type WorkspaceListResult = InferRuntimeSchema<
  typeof workspaceListResultSchema
>;

export const workspaceShowResultSchema = makeEffectRuntimeSchema(
  workspaceShowResultEffectSchema,
);
export type WorkspaceShowResult = InferRuntimeSchema<
  typeof workspaceShowResultSchema
>;

export const workspaceMembershipAttachResultSchema = makeEffectRuntimeSchema(
  workspaceMembershipAttachResultEffectSchema,
);
export type WorkspaceMembershipAttachResult = InferRuntimeSchema<
  typeof workspaceMembershipAttachResultSchema
>;

export const workspaceSelectResultSchema = makeEffectRuntimeSchema(
  workspaceSelectResultEffectSchema,
);
export type WorkspaceSelectResult = InferRuntimeSchema<
  typeof workspaceSelectResultSchema
>;

export const workspaceRepositoryAttachResultSchema = makeEffectRuntimeSchema(
  workspaceRepositoryAttachResultEffectSchema,
);
export type WorkspaceRepositoryAttachResult = InferRuntimeSchema<
  typeof workspaceRepositoryAttachResultSchema
>;

export type WorkspaceContextOperationResult =
  | WorkspaceContextShowResult
  | WorkspaceMembershipAttachResult
  | WorkspaceSelectResult;

export type ProjectWorkspaceResult =
  | ProjectListResult
  | ProjectRegisterResult
  | ProjectShowResult
  | WorkspaceContextOperationResult
  | WorkspaceListResult
  | WorkspaceRepositoryAttachResult
  | WorkspaceShowResult;

export { type CommandReceipt } from "../command-receipt/contract.js";
export { MAX_WORKSPACE_MEMBERSHIPS } from "./policy.js";
export {
  PROJECT_SCHEMA_VERSION,
  REPOSITORY_SCHEMA_VERSION,
  WORKSPACE_CHECKOUT_SCHEMA_VERSION,
  WORKSPACE_CONTEXT_SCHEMA_VERSION,
  WORKSPACE_SCHEMA_VERSION,
  WORKSPACE_SYSTEM_PROMPT_INPUT_SCHEMA_VERSION,
} from "./version.js";
