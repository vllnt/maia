import { makeEffectRuntimeSchema } from "../../runtime-schema/effect-schema.js";
import type { InferRuntimeSchema } from "../../runtime-schema/index.js";

import {
  workspaceBranchesListParametersEffectSchema,
  workspaceBranchesListResultEffectSchema,
  workspaceCodeHostShowParametersEffectSchema,
  workspaceCodeHostShowResultEffectSchema,
} from "./effect-schema.js";

export const workspaceBranchesListResultSchema = makeEffectRuntimeSchema(
  workspaceBranchesListResultEffectSchema,
);
export const workspaceBranchesListParametersSchema = makeEffectRuntimeSchema(
  workspaceBranchesListParametersEffectSchema,
);
export type WorkspaceBranchesListParameters = InferRuntimeSchema<
  typeof workspaceBranchesListParametersSchema
>;
export type WorkspaceBranchesListResult = InferRuntimeSchema<
  typeof workspaceBranchesListResultSchema
>;
export const workspaceCodeHostShowResultSchema = makeEffectRuntimeSchema(
  workspaceCodeHostShowResultEffectSchema,
);
export const workspaceCodeHostShowParametersSchema = makeEffectRuntimeSchema(
  workspaceCodeHostShowParametersEffectSchema,
);
export type WorkspaceCodeHostShowParameters = InferRuntimeSchema<
  typeof workspaceCodeHostShowParametersSchema
>;
export type WorkspaceCodeHostShowResult = InferRuntimeSchema<
  typeof workspaceCodeHostShowResultSchema
>;
