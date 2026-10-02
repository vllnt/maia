import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

const recordedAtPattern =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/u;

const isValidRecordedAt = (value: string): boolean =>
  recordedAtPattern.test(value) &&
  Option.match(DateTime.make(value), {
    onNone: () => false,
    onSome: (dateTime) =>
      DateTime.formatIso(dateTime).slice(0, 19) === value.slice(0, 19),
  });

export const recordedAtEffectSchema = Schema.String.check(
  Schema.isBetweenLength(20, 64),
  Schema.isPattern(recordedAtPattern),
  Schema.makeFilter(isValidRecordedAt, {
    expected: "a valid UTC calendar timestamp",
  }),
);
