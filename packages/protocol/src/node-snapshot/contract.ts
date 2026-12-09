import { makeEffectRuntimeSchema } from "../runtime-schema/effect-schema.js";
import type { InferRuntimeSchema } from "../runtime-schema/index.js";

import {
  nodeSnapshotCreateParametersEffectSchema,
  nodeSnapshotCreateResultEffectSchema,
  nodeSnapshotManifestEffectSchema,
  nodeSnapshotRestoreConfirmParametersEffectSchema,
  nodeSnapshotRestoreConfirmResultEffectSchema,
  nodeSnapshotRestorePreviewParametersEffectSchema,
  nodeSnapshotRestorePreviewResultEffectSchema,
} from "./effect-schema.js";

export { NODE_SNAPSHOT_FORMAT } from "./format.js";

const make = makeEffectRuntimeSchema;

export const nodeSnapshotManifestSchema = make(
  nodeSnapshotManifestEffectSchema,
);
export type NodeSnapshotManifest = InferRuntimeSchema<
  typeof nodeSnapshotManifestSchema
>;

export const nodeSnapshotCreateParametersSchema = make(
  nodeSnapshotCreateParametersEffectSchema,
);
export type NodeSnapshotCreateParameters = InferRuntimeSchema<
  typeof nodeSnapshotCreateParametersSchema
>;
export const nodeSnapshotCreateResultSchema = make(
  nodeSnapshotCreateResultEffectSchema,
);
export type NodeSnapshotCreateResult = InferRuntimeSchema<
  typeof nodeSnapshotCreateResultSchema
>;

export const nodeSnapshotRestorePreviewParametersSchema = make(
  nodeSnapshotRestorePreviewParametersEffectSchema,
);
export type NodeSnapshotRestorePreviewParameters = InferRuntimeSchema<
  typeof nodeSnapshotRestorePreviewParametersSchema
>;
export const nodeSnapshotRestorePreviewResultSchema = make(
  nodeSnapshotRestorePreviewResultEffectSchema,
);
export type NodeSnapshotRestorePreviewResult = InferRuntimeSchema<
  typeof nodeSnapshotRestorePreviewResultSchema
>;
export const nodeSnapshotRestoreConfirmParametersSchema = make(
  nodeSnapshotRestoreConfirmParametersEffectSchema,
);
export type NodeSnapshotRestoreConfirmParameters = InferRuntimeSchema<
  typeof nodeSnapshotRestoreConfirmParametersSchema
>;
export const nodeSnapshotRestoreConfirmResultSchema = make(
  nodeSnapshotRestoreConfirmResultEffectSchema,
);
export type NodeSnapshotRestoreConfirmResult = InferRuntimeSchema<
  typeof nodeSnapshotRestoreConfirmResultSchema
>;
/** The Node snapshot results, as the Node API answers them. */
export type NodeSnapshotResult =
  | NodeSnapshotCreateResult
  | NodeSnapshotRestoreConfirmResult
  | NodeSnapshotRestorePreviewResult;
/** The Node snapshot requests, as the Node API takes them. */
export type NodeSnapshotRequestPayload =
  | {
      readonly method: "node.snapshot.create";
      readonly parameters: NodeSnapshotCreateParameters;
    }
  | {
      readonly method: "node.snapshot.restore.confirm";
      readonly parameters: NodeSnapshotRestoreConfirmParameters;
    }
  | {
      readonly method: "node.snapshot.restore.preview";
      readonly parameters: NodeSnapshotRestorePreviewParameters;
    };
