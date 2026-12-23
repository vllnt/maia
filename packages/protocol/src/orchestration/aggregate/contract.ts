import { makeEffectRuntimeSchema } from "../../runtime-schema/effect-schema.js";
import type { InferRuntimeSchema } from "../../runtime-schema/index.js";
import * as effectSchemas from "../effect-schema.js";

export const orchestrationAggregateSchema = makeEffectRuntimeSchema(
  effectSchemas.orchestrationAggregateEffectSchema,
);

export type OrchestrationAggregate = InferRuntimeSchema<
  typeof orchestrationAggregateSchema
>;
