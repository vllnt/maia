import { Buffer } from "node:buffer";

import { Data } from "effect";

/** Normal-mode xterm sequences; application cursor mode is not known here. */
const NAMED_KEYS: ReadonlyMap<string, string> = new Map([
  ["Backspace", "\u007F"],
  ["Delete", "\u001B[3~"],
  ["Down", "\u001B[B"],
  ["End", "\u001B[F"],
  ["Enter", "\r"],
  ["Escape", "\u001B"],
  ["F1", "\u001BOP"],
  ["F2", "\u001BOQ"],
  ["F3", "\u001BOR"],
  ["F4", "\u001BOS"],
  ["F5", "\u001B[15~"],
  ["F6", "\u001B[17~"],
  ["F7", "\u001B[18~"],
  ["F8", "\u001B[19~"],
  ["F9", "\u001B[20~"],
  ["F10", "\u001B[21~"],
  ["F11", "\u001B[23~"],
  ["F12", "\u001B[24~"],
  ["Home", "\u001B[H"],
  ["Insert", "\u001B[2~"],
  ["Left", "\u001B[D"],
  ["PageDown", "\u001B[6~"],
  ["PageUp", "\u001B[5~"],
  ["Right", "\u001B[C"],
  ["Space", " "],
  ["Tab", "\t"],
  ["Up", "\u001B[A"],
]);

/** A key name no table entry matches; the command reports it as a usage error. */
export class UnknownKeyError extends Data.TaggedError("UnknownKeyError")<{
  readonly message: string;
}> {}

/** The key names `--keys` accepts, for help and error text. */
export const TERMINAL_KEY_NAMES: readonly string[] = [
  ...NAMED_KEYS.keys(),
  "C-<a..z>",
  "M-<char>",
];

const bytesOfKey = (name: string): string => {
  const named = NAMED_KEYS.get(name);
  if (named !== undefined) return named;
  if (/^C-[a-z]$/u.test(name)) {
    return String.fromCodePoint((name.codePointAt(2) ?? 0) - 0x60);
  }
  const alt = /^M-(\P{Cc})$/u.exec(name);
  if (alt?.[1] !== undefined) return `\u001B${alt[1]}`;
  throw new UnknownKeyError({
    message: `Unknown key '${name}'. Keys: ${TERMINAL_KEY_NAMES.join(", ")}.`,
  });
};

/**
 * The UTF-8 bytes of typed input, in command-line order: a
 * `--text` part is literal, a `--keys` part is whitespace-separated key names.
 */
export const terminalInputBytes = (
  parts: Iterable<readonly [option: string, value: string]>,
): Buffer =>
  Buffer.from(
    [...parts]
      .map(([option, value]) =>
        option === "--text"
          ? value
          : value
              .split(/\s+/u)
              .filter((name) => name !== "")
              .map(bytesOfKey)
              .join(""),
      )
      .join(""),
    "utf8",
  );
