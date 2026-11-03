import * as Schema from "effect/Schema";

/** JSON text to an unknown value, failing with a Schema error. */
export const decodeJson = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Unknown),
);
