import { makeEffectRuntimeSchema } from "../runtime-schema/effect-schema.js";
import type { InferRuntimeSchema } from "../runtime-schema/index.js";

import * as S from "./effect-schema.js";
import type { LiveTerminalResult } from "./live-contract.js";

const wrap = makeEffectRuntimeSchema;

export const terminalSchema = wrap(S.terminalEffectSchema);
export type Terminal = InferRuntimeSchema<typeof terminalSchema>;

export const terminalEventSchema = wrap(S.terminalEventEffectSchema);
export type TerminalEvent = InferRuntimeSchema<typeof terminalEventSchema>;

export const terminalChunkSchema = wrap(S.terminalChunkEffectSchema);
export type TerminalChunk = InferRuntimeSchema<typeof terminalChunkSchema>;

export const terminalCreateParametersSchema = wrap(
  S.terminalCreateParametersEffectSchema,
);
export type TerminalCreateParameters = InferRuntimeSchema<
  typeof terminalCreateParametersSchema
>;

export const terminalListParametersSchema = wrap(
  S.terminalListParametersEffectSchema,
);
export type TerminalListParameters = InferRuntimeSchema<
  typeof terminalListParametersSchema
>;

export const terminalShowParametersSchema = wrap(
  S.terminalShowParametersEffectSchema,
);
export type TerminalShowParameters = InferRuntimeSchema<
  typeof terminalShowParametersSchema
>;

export const terminalEventsListParametersSchema = wrap(
  S.terminalEventsListParametersEffectSchema,
);
export type TerminalEventsListParameters = InferRuntimeSchema<
  typeof terminalEventsListParametersSchema
>;

export const terminalReadParametersSchema = wrap(
  S.terminalReadParametersEffectSchema,
);
export type TerminalReadParameters = InferRuntimeSchema<
  typeof terminalReadParametersSchema
>;

export const terminalScreenParametersSchema = wrap(
  S.terminalScreenParametersEffectSchema,
);
export type TerminalScreenParameters = InferRuntimeSchema<
  typeof terminalScreenParametersSchema
>;

export const terminalWaitParametersSchema = wrap(
  S.terminalWaitParametersEffectSchema,
);
export type TerminalWaitParameters = InferRuntimeSchema<
  typeof terminalWaitParametersSchema
>;

export const terminalCreateResultSchema = wrap(
  S.terminalCreateResultEffectSchema,
);
export type TerminalCreateResult = InferRuntimeSchema<
  typeof terminalCreateResultSchema
>;

export const terminalListResultSchema = wrap(S.terminalListResultEffectSchema);
export type TerminalListResult = InferRuntimeSchema<
  typeof terminalListResultSchema
>;

export const terminalShowResultSchema = wrap(S.terminalShowResultEffectSchema);
export type TerminalShowResult = InferRuntimeSchema<
  typeof terminalShowResultSchema
>;

export const terminalEventsListResultSchema = wrap(
  S.terminalEventsListResultEffectSchema,
);
export type TerminalEventsListResult = InferRuntimeSchema<
  typeof terminalEventsListResultSchema
>;

export const terminalReadResultSchema = wrap(S.terminalReadResultEffectSchema);
export type TerminalReadResult = InferRuntimeSchema<
  typeof terminalReadResultSchema
>;

export const terminalScreenResultSchema = wrap(
  S.terminalScreenResultEffectSchema,
);
export type TerminalScreenResult = InferRuntimeSchema<
  typeof terminalScreenResultSchema
>;

export const terminalWaitResultSchema = wrap(S.terminalWaitResultEffectSchema);
export type TerminalWaitResult = InferRuntimeSchema<
  typeof terminalWaitResultSchema
>;

export type TerminalResult =
  | LiveTerminalResult
  | TerminalCreateResult
  | TerminalEventsListResult
  | TerminalListResult
  | TerminalReadResult
  | TerminalScreenResult
  | TerminalShowResult
  | TerminalWaitResult;

export { MAX_TERMINAL_CHUNK_BYTES } from "./policy.js";
