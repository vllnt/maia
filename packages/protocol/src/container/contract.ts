import { makeEffectRuntimeSchema } from "../runtime-schema/effect-schema.js";
import type { InferRuntimeSchema } from "../runtime-schema/index.js";

import {
  containerCreateConfirmParametersEffectSchema,
  containerCreateConfirmResultEffectSchema,
  containerCreatePreviewParametersEffectSchema,
  containerCreatePreviewResultEffectSchema,
  containerEffectSchema,
  containerIndexListParametersEffectSchema,
  containerIndexListResultEffectSchema,
  containerListParametersEffectSchema,
  containerListResultEffectSchema,
  containerProjectSummaryEffectSchema,
  containerRenameConfirmParametersEffectSchema,
  containerRenameConfirmResultEffectSchema,
  containerRenamePreviewParametersEffectSchema,
  containerRenamePreviewResultEffectSchema,
  containerShowParametersEffectSchema,
  containerShowResultEffectSchema,
} from "./effect-schema.js";

export { containerIndexRows } from "./effect-schema.js";

export const containerSchema = makeEffectRuntimeSchema(containerEffectSchema);
export type Container = InferRuntimeSchema<typeof containerSchema>;
export const containerProjectSummarySchema = makeEffectRuntimeSchema(
  containerProjectSummaryEffectSchema,
);
export type ContainerProjectSummary = InferRuntimeSchema<
  typeof containerProjectSummarySchema
>;
export const containerListParametersSchema = makeEffectRuntimeSchema(
  containerListParametersEffectSchema,
);
export type ContainerListParameters = InferRuntimeSchema<
  typeof containerListParametersSchema
>;
export const containerListResultSchema = makeEffectRuntimeSchema(
  containerListResultEffectSchema,
);
export type ContainerListResult = InferRuntimeSchema<
  typeof containerListResultSchema
>;
export const containerShowParametersSchema = makeEffectRuntimeSchema(
  containerShowParametersEffectSchema,
);
export type ContainerShowParameters = InferRuntimeSchema<
  typeof containerShowParametersSchema
>;
export const containerShowResultSchema = makeEffectRuntimeSchema(
  containerShowResultEffectSchema,
);
export type ContainerShowResult = InferRuntimeSchema<
  typeof containerShowResultSchema
>;
export const containerIndexListParametersSchema = makeEffectRuntimeSchema(
  containerIndexListParametersEffectSchema,
);
export type ContainerIndexListParameters = InferRuntimeSchema<
  typeof containerIndexListParametersSchema
>;
export const containerIndexListResultSchema = makeEffectRuntimeSchema(
  containerIndexListResultEffectSchema,
);
export type ContainerIndexListResult = InferRuntimeSchema<
  typeof containerIndexListResultSchema
>;
/** One Workspace of an index page and the Projects of it the page holds. */
export type ContainerIndexEntry = ContainerIndexListResult["items"][number];
export type ContainerIndexProject = ContainerIndexEntry["projects"][number];
export const containerCreatePreviewParametersSchema = makeEffectRuntimeSchema(
  containerCreatePreviewParametersEffectSchema,
);
export type ContainerCreatePreviewParameters = InferRuntimeSchema<
  typeof containerCreatePreviewParametersSchema
>;
export const containerCreatePreviewResultSchema = makeEffectRuntimeSchema(
  containerCreatePreviewResultEffectSchema,
);
export type ContainerCreatePreviewResult = InferRuntimeSchema<
  typeof containerCreatePreviewResultSchema
>;
export const containerCreateConfirmParametersSchema = makeEffectRuntimeSchema(
  containerCreateConfirmParametersEffectSchema,
);
export type ContainerCreateConfirmParameters = InferRuntimeSchema<
  typeof containerCreateConfirmParametersSchema
>;
export const containerCreateConfirmResultSchema = makeEffectRuntimeSchema(
  containerCreateConfirmResultEffectSchema,
);
export type ContainerCreateConfirmResult = InferRuntimeSchema<
  typeof containerCreateConfirmResultSchema
>;
export const containerRenamePreviewParametersSchema = makeEffectRuntimeSchema(
  containerRenamePreviewParametersEffectSchema,
);
export type ContainerRenamePreviewParameters = InferRuntimeSchema<
  typeof containerRenamePreviewParametersSchema
>;
export const containerRenamePreviewResultSchema = makeEffectRuntimeSchema(
  containerRenamePreviewResultEffectSchema,
);
export type ContainerRenamePreviewResult = InferRuntimeSchema<
  typeof containerRenamePreviewResultSchema
>;
export const containerRenameConfirmParametersSchema = makeEffectRuntimeSchema(
  containerRenameConfirmParametersEffectSchema,
);
export type ContainerRenameConfirmParameters = InferRuntimeSchema<
  typeof containerRenameConfirmParametersSchema
>;
export const containerRenameConfirmResultSchema = makeEffectRuntimeSchema(
  containerRenameConfirmResultEffectSchema,
);
export type ContainerRenameConfirmResult = InferRuntimeSchema<
  typeof containerRenameConfirmResultSchema
>;
