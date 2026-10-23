import { makeEffectRuntimeSchema } from "../runtime-schema/effect-schema.js";
import type { InferRuntimeSchema } from "../runtime-schema/index.js";

import {
  teamWorkspaceBootstrapApplyParametersEffectSchema,
  teamWorkspaceBootstrapApplyResultEffectSchema,
  teamWorkspaceBootstrapPreviewParametersEffectSchema,
  teamWorkspaceBootstrapPreviewResultEffectSchema,
} from "./effect-schema.js";
import type { TEAM_WORKSPACE_BOOTSTRAP_ERROR_CODES } from "./policy.js";

export const teamWorkspaceBootstrapPreviewParametersSchema =
  makeEffectRuntimeSchema(teamWorkspaceBootstrapPreviewParametersEffectSchema);
export type TeamWorkspaceBootstrapPreviewParameters = InferRuntimeSchema<
  typeof teamWorkspaceBootstrapPreviewParametersSchema
>;

export const teamWorkspaceBootstrapApplyParametersSchema =
  makeEffectRuntimeSchema(teamWorkspaceBootstrapApplyParametersEffectSchema);
export type TeamWorkspaceBootstrapApplyParameters = InferRuntimeSchema<
  typeof teamWorkspaceBootstrapApplyParametersSchema
>;

export const teamWorkspaceBootstrapPreviewResultSchema =
  makeEffectRuntimeSchema(teamWorkspaceBootstrapPreviewResultEffectSchema);
export type TeamWorkspaceBootstrapPreviewResult = InferRuntimeSchema<
  typeof teamWorkspaceBootstrapPreviewResultSchema
>;

export const teamWorkspaceBootstrapApplyResultSchema = makeEffectRuntimeSchema(
  teamWorkspaceBootstrapApplyResultEffectSchema,
);
export type TeamWorkspaceBootstrapApplyResult = InferRuntimeSchema<
  typeof teamWorkspaceBootstrapApplyResultSchema
>;

export type TeamWorkspaceBootstrapErrorCode =
  (typeof TEAM_WORKSPACE_BOOTSTRAP_ERROR_CODES)[number];

export {
  MAX_TEAM_WORKSPACE_BOOTSTRAP_NAME_BYTES,
  TEAM_WORKSPACE_BOOTSTRAP_APPLY_METHOD,
  TEAM_WORKSPACE_BOOTSTRAP_ERROR_CODES,
  TEAM_WORKSPACE_BOOTSTRAP_PREVIEW_METHOD,
  TEAM_WORKSPACE_BOOTSTRAP_PREVIEW_TTL_MILLISECONDS,
  TEAM_WORKSPACE_BOOTSTRAP_SCHEMA_VERSION,
  TEAM_WORKSPACE_BOOTSTRAP_TARGET_TYPE,
} from "./policy.js";
