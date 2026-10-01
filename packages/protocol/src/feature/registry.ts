import { PORTFOLIO_FEATURE } from "../container/portfolio-feature.js";
import type { LocalNodeRequestMethod } from "../local-node/policy/index.js";
import { VOICE_FEATURE } from "../voice/feature.js";

import type {
  MaiaFeatureDescriptor,
  MaiaFeatureSdkBinding,
} from "./descriptor.js";

export {
  VOICE_FEATURE,
  VOICE_FEATURE_OPERATIONS,
  VOICE_FEATURE_SCHEMA_VERSION,
} from "../voice/feature.js";
export {
  defineMaiaFeature,
  MAIA_FEATURE_REGISTRY_SCHEMA_VERSION,
  type MaiaFeatureDescriptor,
  type MaiaFeatureExposurePolicy,
  type MaiaFeatureOperationDescriptor,
  type MaiaFeaturePrimitive,
  type MaiaFeatureRiskPolicy,
  type MaiaFeatureSdkBinding,
  type MaiaFeatureSourceReference,
  type MaiaFeatureVoiceActionBinding,
} from "./descriptor.js";

export const MAIA_FEATURE_REGISTRY = [
  VOICE_FEATURE,
  PORTFOLIO_FEATURE,
] as const satisfies readonly MaiaFeatureDescriptor[];

export const MAIA_FEATURE_OPERATIONS = [
  ...VOICE_FEATURE.operations,
  ...PORTFOLIO_FEATURE.operations,
] as const;

export type MaiaRegisteredFeature = (typeof MAIA_FEATURE_REGISTRY)[number];
export type MaiaRegisteredFeatureId = MaiaRegisteredFeature["id"];
export type MaiaRegisteredFeatureOperation =
  (typeof MAIA_FEATURE_OPERATIONS)[number];
export type MaiaFeatureOperationMethod =
  MaiaRegisteredFeatureOperation["method"];
export type MaiaFeatureNodeHandler =
  MaiaRegisteredFeatureOperation["nodeHandler"];
export type MaiaFeatureNodeHandlerMethod<
  THandler extends MaiaFeatureNodeHandler,
> = Extract<
  MaiaRegisteredFeatureOperation,
  { readonly nodeHandler: THandler }
>["method"];

export type MaiaFeatureSdkBindingCatalog = {
  readonly [
    TOperation in MaiaRegisteredFeatureOperation as TOperation["method"]
  ]: TOperation["sdk"] extends MaiaFeatureSdkBinding
    ? TOperation["sdk"]
    : never;
};

export const isMaiaFeatureNodeHandlerMethod = <
  const THandler extends MaiaFeatureNodeHandler,
>(
  handler: THandler,
  method: LocalNodeRequestMethod,
): method is MaiaFeatureNodeHandlerMethod<THandler> =>
  MAIA_FEATURE_OPERATIONS.some(
    (operation) =>
      operation.nodeHandler === handler && operation.method === method,
  );
