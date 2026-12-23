import { makeEffectRuntimeSchema } from "../../runtime-schema/effect-schema.js";
import type { InferRuntimeSchema } from "../../runtime-schema/index.js";
import {
  sessionRemoteChildEffectSchema,
  sessionResumeParametersEffectSchema,
  sessionResumeResultEffectSchema,
  sessionSpawnRecordParametersEffectSchema,
  sessionSpawnRecordResultEffectSchema,
  sessionStopParametersEffectSchema,
  sessionStopResultEffectSchema,
} from "../effect-schema.js";

export const sessionStopParametersSchema = makeEffectRuntimeSchema(
  sessionStopParametersEffectSchema,
);

export type SessionStopParameters = InferRuntimeSchema<
  typeof sessionStopParametersSchema
>;

export const sessionStopResultSchema = makeEffectRuntimeSchema(
  sessionStopResultEffectSchema,
);

export type SessionStopResult = InferRuntimeSchema<
  typeof sessionStopResultSchema
>;

export const sessionResumeParametersSchema = makeEffectRuntimeSchema(
  sessionResumeParametersEffectSchema,
);

export type SessionResumeParameters = InferRuntimeSchema<
  typeof sessionResumeParametersSchema
>;

export const sessionResumeResultSchema = makeEffectRuntimeSchema(
  sessionResumeResultEffectSchema,
);

export type SessionResumeResult = InferRuntimeSchema<
  typeof sessionResumeResultSchema
>;

/** A child on another Node as its parent's Node records it: linked, or orphaned since a cancel got no answer (D-SPAWN). */
export const sessionRemoteChildSchema = makeEffectRuntimeSchema(
  sessionRemoteChildEffectSchema,
);
export const sessionSpawnRecordParametersSchema = makeEffectRuntimeSchema(
  sessionSpawnRecordParametersEffectSchema,
);
export const sessionSpawnRecordResultSchema = makeEffectRuntimeSchema(
  sessionSpawnRecordResultEffectSchema,
);

export type SessionRemoteChild = InferRuntimeSchema<
  typeof sessionRemoteChildSchema
>;
export type SessionSpawnRecordParameters = InferRuntimeSchema<
  typeof sessionSpawnRecordParametersSchema
>;
export type SessionSpawnRecordResult = InferRuntimeSchema<
  typeof sessionSpawnRecordResultSchema
>;
