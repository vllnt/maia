import { makeEffectRuntimeSchema } from "../runtime-schema/effect-schema.js";
import type { InferRuntimeSchema } from "../runtime-schema/index.js";

import {
  eventsWatchFrameEffectSchema,
  eventsWatchSubscribeEffectSchema,
} from "./effect-schema.js";

export const eventsWatchSubscribeSchema = makeEffectRuntimeSchema(
  eventsWatchSubscribeEffectSchema,
);
export type EventsWatchSubscribe = InferRuntimeSchema<
  typeof eventsWatchSubscribeSchema
>;
export const eventsWatchFrameSchema = makeEffectRuntimeSchema(
  eventsWatchFrameEffectSchema,
);
export type EventsWatchFrame = InferRuntimeSchema<
  typeof eventsWatchFrameSchema
>;
