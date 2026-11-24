import * as Schema from "effect/Schema";

import { protocolIdentifierEffectSchema } from "../envelope/effect-schema.js";

/** The Node issues an Agent's identifier when a person previews its creation. */
export const agentIdentifierEffectSchema = protocolIdentifierEffectSchema.check(
  Schema.isPattern(/^agent_[a-f0-9]{32}$/u),
);

export const agentDefinitionReferenceEffectSchema = Schema.Struct({
  contentDigest: Schema.String.check(
    Schema.isPattern(/^sha256:[a-f0-9]{64}$/u),
  ),
  key: Schema.String.check(
    Schema.isBetweenLength(1, 128),
    Schema.isPattern(/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/u),
  ),
  version: Schema.String.check(
    Schema.isBetweenLength(1, 128),
    Schema.isPattern(/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/u),
  ),
});
