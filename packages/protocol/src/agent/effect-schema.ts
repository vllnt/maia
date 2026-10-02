import * as Schema from "effect/Schema";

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
