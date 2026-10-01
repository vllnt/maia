import * as Schema from "effect/Schema";

export const aggregateRevisionEffectSchema = Schema.String.check(
  Schema.isLengthBetween(1, 19),
  Schema.isPattern(/^(?:0|[1-9]\d*)$/u),
  Schema.makeFilter(
    (value) =>
      /^(?:0|[1-9]\d*)$/u.test(value) &&
      BigInt(value) <= 9_223_372_036_854_775_807n,
    { expected: "a signed 64-bit non-negative revision" },
  ),
);
