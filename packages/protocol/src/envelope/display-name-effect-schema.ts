import * as Schema from "effect/Schema";

const MAX_DISPLAY_NAME_CHARACTERS = 128;

const isSafeDisplayName = (value: string): boolean =>
  Array.from(value, (character) => {
    const point = character.codePointAt(0);
    return (
      point !== undefined &&
      point > 31 &&
      (point < 127 || point > 159) &&
      point !== 8232 &&
      point !== 8233
    );
  }).every(Boolean);

export const displayNameEffectSchema = Schema.Trim.check(
  Schema.isBetweenLength(1, MAX_DISPLAY_NAME_CHARACTERS),
  Schema.makeFilter(isSafeDisplayName, {
    expected: "a display name without terminal or line controls",
  }),
);
