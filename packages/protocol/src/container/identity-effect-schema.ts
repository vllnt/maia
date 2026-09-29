import * as Schema from "effect/Schema";

import { protocolIdentifierEffectSchema } from "../envelope/envelope-effect-schema.js";

export const containerIdentifierEffectSchema =
  protocolIdentifierEffectSchema.check(
    Schema.isPattern(/^container_[A-Za-z0-9_-]+$/u),
  );
