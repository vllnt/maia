/** How much of a terminal's output the pane keeps: the newest characters. */
export const KEEP_CHARACTERS = 64 * 1024;

const ESCAPE = String.fromCodePoint(27);
const BELL = String.fromCodePoint(7);

/**
 * Terminal control sequences: CSI (`ESC [ … final`), OSC (`ESC ] … BEL` or
 * `ESC ] … ESC \`) and the two-character escapes. A plain-text view drops them.
 */
const CONTROL = new RegExp(
  [
    `${ESCAPE}\\[[0-?]*[ -/]*[@-~]`,
    `${ESCAPE}\\][^${BELL}${ESCAPE}]*(?:${BELL}|${ESCAPE}\\\\)`,
    `${ESCAPE}[@-Z\\\\-_]`,
  ].join("|"),
  "gu",
);

/** One chunk's bytes as text; a character split across two chunks shows as a replacement mark. */
export const textOfChunk = (bytesBase64: string): string =>
  new TextDecoder().decode(
    Uint8Array.from(
      atob(bytesBase64),
      (character) => character.codePointAt(0) ?? 0,
    ),
  );

/** Terminal output as plain text: no control sequences, and line ends as `\n`. */
export const plainOf = (raw: string): string =>
  raw.replaceAll(CONTROL, "").replaceAll("\r\n", "\n").replaceAll("\r", "");

/** The output held so far with more appended, cut to the newest `KEEP_CHARACTERS`. */
export const appendOutput = (held: string, more: string): string => {
  const all = held + more;
  return all.length > KEEP_CHARACTERS ? all.slice(-KEEP_CHARACTERS) : all;
};

/** A line the person typed as the bytes a terminal takes: UTF-8, ending with Enter (CR). */
export const inputOf = (text: string): string => {
  const bytes = new TextEncoder().encode(`${text}\r`);
  return btoa(Array.from(bytes, (byte) => String.fromCodePoint(byte)).join(""));
};
