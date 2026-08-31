import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import type {
  RuntimeSchema,
  RuntimeSchemaFailure,
  RuntimeSchemaSuccess,
} from "./runtime-schema.js";

const strictWireOptions = {
  errors: "all",
  onExcessProperty: "error",
  reportInput: false,
} as const;

export const makeEffectRuntimeSchema = <
  TSchema extends Schema.ConstraintDecoder<unknown>,
>(
  schema: TSchema,
): RuntimeSchema<TSchema["Type"]> => {
  const parse = Schema.decodeUnknownSync(schema, strictWireOptions);
  const safeParse = Schema.decodeUnknownResult(schema, strictWireOptions);

  return {
    parse,
    safeParse: (input) =>
      Result.match(safeParse(input), {
        onFailure: (error): RuntimeSchemaFailure => ({
          error,
          success: false,
        }),
        onSuccess: (data): RuntimeSchemaSuccess<TSchema["Type"]> => ({
          data,
          success: true,
        }),
      }),
  };
};
