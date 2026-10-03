import { MAX_SESSION_TITLE_LENGTH } from "@maiaos/protocol";

/** A terminal control character or a line or paragraph separator. */
const isControl = (character: string): boolean => {
  const point = character.codePointAt(0) ?? 0;
  return (
    point <= 31 ||
    (point >= 127 && point <= 159) ||
    point === 8232 ||
    point === 8233
  );
};

/** Keeps whole characters while the text fits `limit` UTF-16 code units. */
const truncate = (text: string, limit: number): string =>
  Array.from(text, (character) => character).reduce(
    (kept, character) =>
      kept.length + character.length <= limit ? kept + character : kept,
    "",
  );

/**
 * The title a Session takes from its first turn: the first line with text,
 * its runs of spaces collapsed and control characters dropped, cut to the
 * title bound with an ellipsis. Undefined when the turn has no text.
 */
export const defaultSessionTitle = (text: string): string | undefined => {
  const line = text
    .split(/\r\n|[\n\r\u2028\u2029]/u)
    .map((candidate) =>
      Array.from(candidate, (character) =>
        isControl(character) ? " " : character,
      )
        .join("")
        .replaceAll(/\s+/gu, " ")
        .trim(),
    )
    .find((candidate) => candidate !== "");
  if (line === undefined) return undefined;
  if (line.length <= MAX_SESSION_TITLE_LENGTH) return line;
  return `${truncate(line, MAX_SESSION_TITLE_LENGTH - 1).trimEnd()}…`;
};
