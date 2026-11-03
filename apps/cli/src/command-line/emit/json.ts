import * as Effect from "effect/Effect";

import { isTerminalControl } from "./rows.js";

/**
 * The decoder loads with the first decode. The command-line scope is on the
 * startup path, and evaluating Effect Schema there would cost every
 * invocation, `help` and `version` included, about 15 ms.
 */
const loadDecoder = () => import("./json-decoder.js");

const DEL = 127;
const ASTRAL = 65_536;
const HIGH_SURROGATE = 55_296;
const LOW_SURROGATE = 56_320;
const SURROGATE_SPAN = 1024;

const unitEscape = (unit: number): string =>
  `\\u${unit.toString(16).padStart(4, "0")}`;

/** A character as `\u` escapes: one, or a surrogate pair above U+FFFF. */
const escapeCharacter = (point: number): string => {
  if (point < ASTRAL) return unitEscape(point);
  const offset = point - ASTRAL;
  return (
    unitEscape(HIGH_SURROGATE + Math.floor(offset / SURROGATE_SPAN)) +
    unitEscape(LOW_SURROGATE + (offset % SURROGATE_SPAN))
  );
};

/**
 * One line of JSON for stdout or stderr. `JSON.stringify` escapes the C0
 * controls alone; this line escapes the DEL, C1, separator and format controls
 * too, so text from a host cannot act on a terminal. It decodes to the same
 * value.
 */
export const jsonLine = (value: unknown): string => {
  const escaped = Array.from(JSON.stringify(value), (character) => {
    const point = character.codePointAt(0) ?? 0;
    return point >= DEL && isTerminalControl(character)
      ? escapeCharacter(point)
      : character;
  }).join("");
  return `${escaped}\n`;
};

/** JSON text as an unknown value; malformed text fails with `failure()`. */
export const decodeJsonText = <TError>(
  text: string,
  failure: () => TError,
): Effect.Effect<unknown, TError> =>
  Effect.promise(loadDecoder).pipe(
    Effect.flatMap((decoder) => decoder.decodeJson(text)),
    Effect.mapError(failure),
  );
