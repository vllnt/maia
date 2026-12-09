import { makeEffectRuntimeSchema } from "../runtime-schema/effect-schema.js";
import type { InferRuntimeSchema } from "../runtime-schema/index.js";

import {
  sourceControlRepositoriesListParametersEffectSchema,
  sourceControlRepositoriesListResultEffectSchema,
  sourceControlStatusParametersEffectSchema,
  sourceControlStatusResultEffectSchema,
} from "./effect-schema.js";

export const sourceControlStatusParametersSchema = makeEffectRuntimeSchema(
  sourceControlStatusParametersEffectSchema,
);
export type SourceControlStatusParameters = InferRuntimeSchema<
  typeof sourceControlStatusParametersSchema
>;

export const sourceControlStatusResultSchema = makeEffectRuntimeSchema(
  sourceControlStatusResultEffectSchema,
);
export type SourceControlStatusResult = InferRuntimeSchema<
  typeof sourceControlStatusResultSchema
>;

/** One provider in a status answer: supported with its state, or named as not supported yet. */
export type SourceControlProvider =
  SourceControlStatusResult["providers"][number];
/** Where a supported provider stands on this Node. */
export type SourceControlState = Extract<
  SourceControlProvider,
  { readonly support: "supported" }
>["state"];

export const sourceControlRepositoriesListParametersSchema =
  makeEffectRuntimeSchema(sourceControlRepositoriesListParametersEffectSchema);
export type SourceControlRepositoriesListParameters = InferRuntimeSchema<
  typeof sourceControlRepositoriesListParametersSchema
>;

export const sourceControlRepositoriesListResultSchema =
  makeEffectRuntimeSchema(sourceControlRepositoriesListResultEffectSchema);
export type SourceControlRepositoriesListResult = InferRuntimeSchema<
  typeof sourceControlRepositoriesListResultSchema
>;

/** One repository a list answers. */
export type SourceControlRepository =
  SourceControlRepositoriesListResult["repositories"][number];

/** The source-control requests the Node API carries. */
export type SourceControlRequestPayload =
  | {
      readonly method: "source-control.repositories.list";
      readonly parameters: SourceControlRepositoriesListParameters;
    }
  | {
      readonly method: "source-control.status";
      readonly parameters: SourceControlStatusParameters;
    };

/** Each source-control answer. */
export type SourceControlResult =
  SourceControlRepositoriesListResult | SourceControlStatusResult;

/**
 * The key a checkout and a provider repository share, so a client can tell
 * a repository it lists is on the machine already: the host and the
 * `owner/name` path, in lower case, since the provider ignores case.
 */
export const sourceControlCheckoutKey = (
  host: string,
  repository: string,
): string => `${host}/${repository}`.toLowerCase();
