import { makeEffectRuntimeSchema } from "../../runtime-schema/effect-schema.js";
import type { InferRuntimeSchema } from "../../runtime-schema/index.js";

import {
  PR_MERGE_METHODS as mergeMethods,
  prMergeConfirmParametersEffectSchema,
  prMergeConfirmResultEffectSchema,
  prMergePreviewParametersEffectSchema,
  prMergePreviewResultEffectSchema,
  PULL_REQUEST_TARGET_TYPE as pullRequestTargetType,
  pullRequestTargetId as targetIdOfPullRequest,
} from "./effect-schema.js";

/** How the code host merges a pull request; a repository allows one or more. */
export const PR_MERGE_METHODS: readonly ["squash", "merge", "rebase"] =
  mergeMethods;

/** A merge receipt's target type: the pull request it merged. */
export const PULL_REQUEST_TARGET_TYPE: "pull-request" = pullRequestTargetType;

/** A pull request as a receipt names it: `owner:name:number`. */
export const pullRequestTargetId = (
  repository: string,
  number: number,
): string => targetIdOfPullRequest(repository, number);

export const prMergePreviewParametersSchema = makeEffectRuntimeSchema(
  prMergePreviewParametersEffectSchema,
);
export type PrMergePreviewParameters = InferRuntimeSchema<
  typeof prMergePreviewParametersSchema
>;
export const prMergePreviewResultSchema = makeEffectRuntimeSchema(
  prMergePreviewResultEffectSchema,
);
export type PrMergePreviewResult = InferRuntimeSchema<
  typeof prMergePreviewResultSchema
>;
export const prMergeConfirmParametersSchema = makeEffectRuntimeSchema(
  prMergeConfirmParametersEffectSchema,
);
export type PrMergeConfirmParameters = InferRuntimeSchema<
  typeof prMergeConfirmParametersSchema
>;
export const prMergeConfirmResultSchema = makeEffectRuntimeSchema(
  prMergeConfirmResultEffectSchema,
);
export type PrMergeConfirmResult = InferRuntimeSchema<
  typeof prMergeConfirmResultSchema
>;
/** Either merge result, as the Node answers it. */
export type PrMergeResult = PrMergeConfirmResult | PrMergePreviewResult;
/** Either merge request, as the Node takes it. */
export type PrMergeRequest =
  | {
      readonly method: "pr.merge.confirm";
      readonly parameters: PrMergeConfirmParameters;
    }
  | {
      readonly method: "pr.merge.preview";
      readonly parameters: PrMergePreviewParameters;
    };
