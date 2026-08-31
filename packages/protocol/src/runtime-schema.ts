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
