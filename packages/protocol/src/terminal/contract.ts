import type { InferRuntimeSchema } from "../runtime-schema/runtime-schema.js";
import { makeEffectRuntimeSchema } from "../runtime-schema/runtime-schema-effect.js";

import {
  terminalChunkEffectSchema,
  terminalCreateParametersEffectSchema,
  terminalCreateResultEffectSchema,
  terminalEffectSchema,
  terminalEventEffectSchema,
  terminalEventsListParametersEffectSchema,
  terminalEventsListResultEffectSchema,
  terminalListParametersEffectSchema,
  terminalListResultEffectSchema,
  terminalReadParametersEffectSchema,
  terminalReadResultEffectSchema,
  terminalShowParametersEffectSchema,
  terminalShowResultEffectSchema,
} from "./effect-schema.js";
import type { LiveTerminalResult } from "./live-contract.js";

export const terminalSchema = makeEffectRuntimeSchema(terminalEffectSchema);
export type Terminal = InferRuntimeSchema<typeof terminalSchema>;

export const terminalEventSchema = makeEffectRuntimeSchema(
  terminalEventEffectSchema,
);
export type TerminalEvent = InferRuntimeSchema<typeof terminalEventSchema>;

export const terminalChunkSchema = makeEffectRuntimeSchema(
  terminalChunkEffectSchema,
);
export type TerminalChunk = InferRuntimeSchema<typeof terminalChunkSchema>;

export const terminalCreateParametersSchema = makeEffectRuntimeSchema(
  terminalCreateParametersEffectSchema,
);
export type TerminalCreateParameters = InferRuntimeSchema<
  typeof terminalCreateParametersSchema
>;

export const terminalListParametersSchema = makeEffectRuntimeSchema(
  terminalListParametersEffectSchema,
);
export type TerminalListParameters = InferRuntimeSchema<
  typeof terminalListParametersSchema
>;

export const terminalShowParametersSchema = makeEffectRuntimeSchema(
  terminalShowParametersEffectSchema,
);
export type TerminalShowParameters = InferRuntimeSchema<
  typeof terminalShowParametersSchema
>;

export const terminalEventsListParametersSchema = makeEffectRuntimeSchema(
  terminalEventsListParametersEffectSchema,
);
export type TerminalEventsListParameters = InferRuntimeSchema<
  typeof terminalEventsListParametersSchema
>;

export const terminalReadParametersSchema = makeEffectRuntimeSchema(
  terminalReadParametersEffectSchema,
);
export type TerminalReadParameters = InferRuntimeSchema<
  typeof terminalReadParametersSchema
>;

export const terminalCreateResultSchema = makeEffectRuntimeSchema(
  terminalCreateResultEffectSchema,
);
export type TerminalCreateResult = InferRuntimeSchema<
  typeof terminalCreateResultSchema
>;

export const terminalListResultSchema = makeEffectRuntimeSchema(
  terminalListResultEffectSchema,
);
export type TerminalListResult = InferRuntimeSchema<
  typeof terminalListResultSchema
>;

export const terminalShowResultSchema = makeEffectRuntimeSchema(
  terminalShowResultEffectSchema,
);
export type TerminalShowResult = InferRuntimeSchema<
  typeof terminalShowResultSchema
>;

export const terminalEventsListResultSchema = makeEffectRuntimeSchema(
  terminalEventsListResultEffectSchema,
);
export type TerminalEventsListResult = InferRuntimeSchema<
  typeof terminalEventsListResultSchema
>;

export const terminalReadResultSchema = makeEffectRuntimeSchema(
  terminalReadResultEffectSchema,
);
export type TerminalReadResult = InferRuntimeSchema<
  typeof terminalReadResultSchema
>;

/**
 * Live sessions intentionally reuse the original durable terminal records and
 * queries. These aliases are the exact public adapter; there is no second
 * list/show/read authority.
 */
export const liveTerminalListParametersSchema = terminalListParametersSchema;
export const liveTerminalListResultSchema = terminalListResultSchema;
export const liveTerminalShowParametersSchema = terminalShowParametersSchema;
export const liveTerminalShowResultSchema = terminalShowResultSchema;
export const liveTerminalReadParametersSchema = terminalReadParametersSchema;
export const liveTerminalReadResultSchema = terminalReadResultSchema;
export const liveTerminalEventsListParametersSchema =
  terminalEventsListParametersSchema;
export const liveTerminalEventsListResultSchema =
  terminalEventsListResultSchema;

export type LiveTerminalListParameters = TerminalListParameters;
export type LiveTerminalListResult = TerminalListResult;
export type LiveTerminalShowParameters = TerminalShowParameters;
export type LiveTerminalShowResult = TerminalShowResult;
export type LiveTerminalReadParameters = TerminalReadParameters;
export type LiveTerminalReadResult = TerminalReadResult;
export type LiveTerminalEventsListParameters = TerminalEventsListParameters;
export type LiveTerminalEventsListResult = TerminalEventsListResult;

export type TerminalResult =
  | LiveTerminalResult
  | TerminalCreateResult
  | TerminalEventsListResult
  | TerminalListResult
  | TerminalReadResult
  | TerminalShowResult;

export {
  MAX_TERMINAL_CHUNK_BYTES,
  MAX_TERMINAL_CHUNK_PAGE_SIZE,
  MAX_TERMINAL_EVENT_PAGE_SIZE,
  MAX_TERMINAL_PAGE_SIZE,
} from "./policy.js";
export {
  TERMINAL_CHUNK_SCHEMA_VERSION,
  TERMINAL_EVENT_SCHEMA_VERSION,
  TERMINAL_SCHEMA_VERSION,
} from "./version.js";
