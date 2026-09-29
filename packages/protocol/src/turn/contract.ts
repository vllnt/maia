import type { InferRuntimeSchema } from "../runtime-schema/runtime-schema.js";
import { makeEffectRuntimeSchema } from "../runtime-schema/runtime-schema-effect.js";

import {
  turnEffectSchema,
  turnInputEffectSchema,
  turnInterruptParametersEffectSchema,
  turnInterruptResultEffectSchema,
  turnSendParametersEffectSchema,
  turnSendResultEffectSchema,
  turnShowParametersEffectSchema,
  turnShowResultEffectSchema,
  turnTokenUsageEffectSchema,
  turnWaitParametersEffectSchema,
  turnWaitResultEffectSchema,
} from "./effect-schema.js";

export const turnSchema = makeEffectRuntimeSchema(turnEffectSchema);
export type Turn = InferRuntimeSchema<typeof turnSchema>;

export const turnInputSchema = makeEffectRuntimeSchema(turnInputEffectSchema);
export type TurnInput = InferRuntimeSchema<typeof turnInputSchema>;

export const turnTokenUsageSchema = makeEffectRuntimeSchema(
  turnTokenUsageEffectSchema,
);
export type TurnTokenUsage = InferRuntimeSchema<typeof turnTokenUsageSchema>;

export const turnInterruptParametersSchema = makeEffectRuntimeSchema(
  turnInterruptParametersEffectSchema,
);
export type TurnInterruptParameters = InferRuntimeSchema<
  typeof turnInterruptParametersSchema
>;

export const turnSendParametersSchema = makeEffectRuntimeSchema(
  turnSendParametersEffectSchema,
);
export type TurnSendParameters = InferRuntimeSchema<
  typeof turnSendParametersSchema
>;

export const turnShowParametersSchema = makeEffectRuntimeSchema(
  turnShowParametersEffectSchema,
);
export type TurnShowParameters = InferRuntimeSchema<
  typeof turnShowParametersSchema
>;

export const turnInterruptResultSchema = makeEffectRuntimeSchema(
  turnInterruptResultEffectSchema,
);
export type TurnInterruptResult = InferRuntimeSchema<
  typeof turnInterruptResultSchema
>;

export const turnSendResultSchema = makeEffectRuntimeSchema(
  turnSendResultEffectSchema,
);
export type TurnSendResult = InferRuntimeSchema<typeof turnSendResultSchema>;

export const turnShowResultSchema = makeEffectRuntimeSchema(
  turnShowResultEffectSchema,
);
export type TurnShowResult = InferRuntimeSchema<typeof turnShowResultSchema>;

export const turnWaitParametersSchema = makeEffectRuntimeSchema(
  turnWaitParametersEffectSchema,
);
export type TurnWaitParameters = InferRuntimeSchema<
  typeof turnWaitParametersSchema
>;

export const turnWaitResultSchema = makeEffectRuntimeSchema(
  turnWaitResultEffectSchema,
);
export type TurnWaitResult = InferRuntimeSchema<typeof turnWaitResultSchema>;

export type TurnResult =
  TurnInterruptResult | TurnSendResult | TurnShowResult | TurnWaitResult;

export {
  MAX_TURN_INPUT_BYTES,
  MAX_TURN_RESPONSE_BYTES,
  MAX_TURN_WAIT_IDS,
  MAX_TURN_WAIT_MILLISECONDS,
} from "./policy.js";
export { TURN_SCHEMA_VERSION } from "./version.js";
