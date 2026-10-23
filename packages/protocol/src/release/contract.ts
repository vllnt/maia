import { makeEffectRuntimeSchema } from "../runtime-schema/effect-schema.js";

import { releaseChannelEffectSchema } from "./effect-schema.js";

export const releaseChannelSchema = makeEffectRuntimeSchema(
  releaseChannelEffectSchema,
);
