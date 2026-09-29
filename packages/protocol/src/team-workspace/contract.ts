import type { InferRuntimeSchema } from "../runtime-schema/runtime-schema.js";
import { makeEffectRuntimeSchema } from "../runtime-schema/runtime-schema-effect.js";

import {
  teamWorkspaceActiveContextEffectSchema,
  teamWorkspaceBootstrapApplyParametersEffectSchema,
  teamWorkspaceBootstrapApplyResultEffectSchema,
  teamWorkspaceBootstrapPreviewParametersEffectSchema,
  teamWorkspaceBootstrapPreviewResultEffectSchema,
  teamWorkspaceClientRegistrationEffectSchema,
  teamWorkspaceDeviceIdentityEffectSchema,
  teamWorkspaceDeviceMembershipEffectSchema,
  teamWorkspaceIdentityEffectSchema,
  teamWorkspaceIdentityMembershipScopeEffectSchema,
  teamWorkspaceUserIdentityEffectSchema,
  teamWorkspaceUserMembershipEffectSchema,
} from "./effect-schema.js";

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

export const teamWorkspaceUserIdentitySchema = makeEffectRuntimeSchema(
  teamWorkspaceUserIdentityEffectSchema,
);
export type TeamWorkspaceUserIdentity = InferRuntimeSchema<
  typeof teamWorkspaceUserIdentitySchema
>;

export const teamWorkspaceDeviceIdentitySchema = makeEffectRuntimeSchema(
  teamWorkspaceDeviceIdentityEffectSchema,
);
export type TeamWorkspaceDeviceIdentity = InferRuntimeSchema<
  typeof teamWorkspaceDeviceIdentitySchema
>;

export const teamWorkspaceClientRegistrationSchema = makeEffectRuntimeSchema(
  teamWorkspaceClientRegistrationEffectSchema,
);
export type TeamWorkspaceClientRegistration = InferRuntimeSchema<
  typeof teamWorkspaceClientRegistrationSchema
>;

export const teamWorkspaceIdentitySchema = makeEffectRuntimeSchema(
  teamWorkspaceIdentityEffectSchema,
);
export type TeamWorkspaceIdentity = InferRuntimeSchema<
  typeof teamWorkspaceIdentitySchema
>;

export const teamWorkspaceUserMembershipSchema = makeEffectRuntimeSchema(
  teamWorkspaceUserMembershipEffectSchema,
);
export type TeamWorkspaceUserMembership = InferRuntimeSchema<
  typeof teamWorkspaceUserMembershipSchema
>;

export const teamWorkspaceDeviceMembershipSchema = makeEffectRuntimeSchema(
  teamWorkspaceDeviceMembershipEffectSchema,
);
export type TeamWorkspaceDeviceMembership = InferRuntimeSchema<
  typeof teamWorkspaceDeviceMembershipSchema
>;

export const teamWorkspaceActiveContextSchema = makeEffectRuntimeSchema(
  teamWorkspaceActiveContextEffectSchema,
);
export type TeamWorkspaceActiveContext = InferRuntimeSchema<
  typeof teamWorkspaceActiveContextSchema
>;

export const teamWorkspaceIdentityMembershipScopeSchema =
  makeEffectRuntimeSchema(teamWorkspaceIdentityMembershipScopeEffectSchema);
export type TeamWorkspaceIdentityMembershipScope = InferRuntimeSchema<
  typeof teamWorkspaceIdentityMembershipScopeSchema
>;

export {
  TEAM_WORKSPACE_BOOTSTRAP_SCHEMA_VERSION,
  TEAM_WORKSPACE_IDENTITY_MEMBERSHIP_SCHEMA_VERSION,
} from "./effect-schema.js";
