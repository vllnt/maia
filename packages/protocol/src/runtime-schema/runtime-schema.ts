export type RuntimeSchemaSuccess<TValue> = {
  readonly data: TValue;
  readonly success: true;
};

export type RuntimeSchemaFailure = {
  readonly error: unknown;
  readonly success: false;
};

export type RuntimeSchemaResult<TValue> =
  RuntimeSchemaFailure | RuntimeSchemaSuccess<TValue>;

export type RuntimeParser<TValue> = {
  readonly parse: (input: unknown) => TValue;
};

/**
 * The transport-neutral validation surface exposed by Maia protocol schemas.
 * Effect Schema owns the implementation without leaking its AST or runtime
 * types into public protocol and SDK contracts.
 */
export type RuntimeSchema<TValue> = RuntimeParser<TValue> & {
  readonly safeParse: (input: unknown) => RuntimeSchemaResult<TValue>;
};

export type InferRuntimeSchema<TSchema extends RuntimeSchema<unknown>> =
  TSchema extends RuntimeSchema<infer TValue> ? TValue : never;

export const createRuntimeSchema = <TValue>(
  parse: (input: unknown) => TValue,
): RuntimeSchema<TValue> => ({
  parse,
  safeParse(input) {
    try {
      return { data: parse(input), success: true };
    } catch (error) {
      return { error, success: false };
    }
  },
});

/**
 * A runtime schema typed by a named composition, so a declaration names a
 * type instead of expanding it again in every result. It compiles when the
 * composition and the schema's own type accept each other, in both
 * directions.
 */
export const namedRuntimeSchema =
  <TNamed>() =>
  <TInferred extends TNamed>(
    schema: RuntimeSchema<TInferred>,
    ..._exact: [TNamed] extends [TInferred] ? [] : [never]
  ): RuntimeSchema<TNamed> =>
    schema;
