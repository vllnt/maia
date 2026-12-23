import { makeEffectRuntimeSchema } from "../runtime-schema/effect-schema.js";
import type { InferRuntimeSchema } from "../runtime-schema/index.js";

import {
  eventCursorClaimsEffectSchema,
  eventCursorEffectSchema,
  eventEnvelopeEffectSchema,
  eventIdEffectSchema,
  eventKindEffectSchema,
  federatedEventCursorEffectSchema,
} from "./envelope-effect-schema.js";
import {
  eventsReadParametersEffectSchema,
  eventsReadResultEffectSchema,
} from "./read-effect-schema.js";

export {
  EVENT_CURSOR_PREFIX,
  EVENT_KIND_PATTERN,
  EVENT_SCHEMA_VERSION,
  FEDERATED_EVENT_CURSOR_PREFIX,
  MAX_EVENT_PAYLOAD_BYTES,
} from "./format/index.js";

export const eventEnvelopeSchema = makeEffectRuntimeSchema(
  eventEnvelopeEffectSchema,
);
export type EventEnvelope = InferRuntimeSchema<typeof eventEnvelopeSchema>;
export const eventIdSchema = makeEffectRuntimeSchema(eventIdEffectSchema);
export const eventKindSchema = makeEffectRuntimeSchema(eventKindEffectSchema);
export const eventCursorClaimsSchema = makeEffectRuntimeSchema(
  eventCursorClaimsEffectSchema,
);
export type EventCursorClaims = InferRuntimeSchema<
  typeof eventCursorClaimsSchema
>;
export const eventCursorSchema = makeEffectRuntimeSchema(
  eventCursorEffectSchema,
);
export const federatedEventCursorSchema = makeEffectRuntimeSchema(
  federatedEventCursorEffectSchema,
);

export const eventsReadParametersSchema = makeEffectRuntimeSchema(
  eventsReadParametersEffectSchema,
);
export type EventsReadParameters = InferRuntimeSchema<
  typeof eventsReadParametersSchema
>;
export const eventsReadResultSchema = makeEffectRuntimeSchema(
  eventsReadResultEffectSchema,
);
export type EventsReadResult = InferRuntimeSchema<
  typeof eventsReadResultSchema
>;
