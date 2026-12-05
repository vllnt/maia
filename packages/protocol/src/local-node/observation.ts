import { makeEffectRuntimeSchema } from "../runtime-schema/effect-schema.js";
import type { InferRuntimeSchema } from "../runtime-schema/index.js";

import {
  nodeApiObservationCheckpointEffectSchema,
  nodeApiObservationFrameEffectSchema,
  nodeApiObservationRecordEffectSchema,
  nodeApiObservationScopeEffectSchema,
  nodeApiObservationSubscribeEffectSchema,
  nodeApiObservedAggregateEffectSchema,
} from "./effect-schema.js";

/** The Node API's observation stream: what a client subscribes to and the records, checkpoints and frames it reads back. */

export const nodeApiObservationScopeSchema = makeEffectRuntimeSchema(
  nodeApiObservationScopeEffectSchema,
);
export type NodeApiObservationScope = InferRuntimeSchema<
  typeof nodeApiObservationScopeSchema
>;

export const nodeApiObservationSubscribeSchema = makeEffectRuntimeSchema(
  nodeApiObservationSubscribeEffectSchema,
);
export type NodeApiObservationSubscribe = InferRuntimeSchema<
  typeof nodeApiObservationSubscribeSchema
>;

export const nodeApiObservedAggregateSchema = makeEffectRuntimeSchema(
  nodeApiObservedAggregateEffectSchema,
);
export type NodeApiObservedAggregate = InferRuntimeSchema<
  typeof nodeApiObservedAggregateSchema
>;

export const nodeApiObservationRecordSchema = makeEffectRuntimeSchema(
  nodeApiObservationRecordEffectSchema,
);
export type NodeApiObservationRecord = InferRuntimeSchema<
  typeof nodeApiObservationRecordSchema
>;

export const nodeApiObservationCheckpointSchema = makeEffectRuntimeSchema(
  nodeApiObservationCheckpointEffectSchema,
);
export type NodeApiObservationCheckpoint = InferRuntimeSchema<
  typeof nodeApiObservationCheckpointSchema
>;

export const nodeApiObservationFrameSchema = makeEffectRuntimeSchema(
  nodeApiObservationFrameEffectSchema,
);
export type NodeApiObservationFrame = InferRuntimeSchema<
  typeof nodeApiObservationFrameSchema
>;
