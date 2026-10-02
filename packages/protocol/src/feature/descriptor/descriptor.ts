import type { LocalNodeRequestMethod } from "../../local-node/node-api/index.js";

export const MAIA_FEATURE_REGISTRY_SCHEMA_VERSION = "maia.feature-registry/v1";

export type MaiaFeaturePrimitive =
  | "confirmation"
  | "message"
  | "preview"
  | "read"
  | "receipt"
  | "routine"
  | "rule"
  | "schedule"
  | "skill"
  | "task";

export type MaiaFeatureSourceReference = {
  readonly id: string;
  readonly schemaVersion: string;
  readonly sha256: `sha256:${string}`;
  readonly source?: string;
};

export type MaiaFeatureRiskPolicy = {
  readonly confirmation: "none" | "trusted-client-required";
  readonly effectClass:
    "external-uncertain" | "native-idempotent" | "native-reconcilable" | "none";
  readonly idempotency: "command-id" | "none" | "scope-and-tool-call-id";
  readonly receipt: "none" | "reconciles" | "required";
  readonly receiptMethod?: "turn.send";
  readonly releaseQualified: boolean;
  readonly revisionGuard: boolean;
  readonly risk: "consequential" | "destructive" | "read" | "reversible";
};

export type MaiaFeatureSdkBinding = {
  readonly client: "local-node" | "voice-orchestrator";
  readonly operation: string;
};

export type MaiaFeatureVoiceActionBinding = readonly [
  action: string,
  method: LocalNodeRequestMethod,
  sdkOperation: string,
  releaseQualified: boolean,
];

export type MaiaFeatureExposurePolicy = {
  readonly agent: false | string;
  readonly cli: false | string;
  readonly desktop: "reviewed-renderer-local-node" | false;
  readonly mobile: "sdk-client" | false;
  readonly voice:
    | false
    | {
        readonly bindings: readonly MaiaFeatureVoiceActionBinding[];
        readonly tool: string;
      };
};

export type MaiaFeatureOperationDescriptor = {
  readonly method: LocalNodeRequestMethod;
  readonly nodeHandler: string;
  readonly policy: MaiaFeatureRiskPolicy;
  readonly primitives: readonly MaiaFeaturePrimitive[];
  readonly projections: MaiaFeatureExposurePolicy;
  readonly sdk: MaiaFeatureSdkBinding;
};

export type MaiaFeatureDescriptor = {
  readonly contributions: {
    readonly routines: readonly MaiaFeatureSourceReference[];
    readonly rules: readonly MaiaFeatureSourceReference[];
    readonly schedules: readonly MaiaFeatureSourceReference[];
    readonly skills: readonly MaiaFeatureSourceReference[];
  };
  readonly id: string;
  readonly operations: readonly MaiaFeatureOperationDescriptor[];
  readonly schemaVersion: `maia.feature/${string}/v${number}`;
};

export const defineMaiaFeature = <const TFeature extends MaiaFeatureDescriptor>(
  feature: TFeature,
): TFeature => feature;

/** A feature with no versioned contributions, named by reference in declarations. */
export type MaiaOperationsFeature<
  TId extends string,
  TOperations extends readonly MaiaFeatureOperationDescriptor[],
> = {
  readonly contributions: {
    readonly routines: readonly [];
    readonly rules: readonly [];
    readonly schedules: readonly [];
    readonly skills: readonly [];
  };
  readonly id: TId;
  readonly operations: TOperations;
  readonly schemaVersion: `maia.feature/${TId}/v1`;
};
