import { isControlCharacter, MAX_SESSION_TITLE_LENGTH } from "@maiaos/protocol";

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
        isControlCharacter(character) ? " " : character,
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

const TITLE_SEPARATOR = " · ";

/**
 * The title a manager Session takes when its caller names none: the Project
 * name, a dot and the owner. A title over the bound keeps the whole owner and
 * cuts the Project name with an ellipsis; an owner label is at most 64
 * characters, so a Project name keeps at least some characters.
 */
export const managerSessionTitle = (
  projectName: string,
  owner: string,
): string => {
  const whole = `${projectName}${TITLE_SEPARATOR}${owner}`;
  if (whole.length <= MAX_SESSION_TITLE_LENGTH) return whole;
  const room =
    MAX_SESSION_TITLE_LENGTH - owner.length - TITLE_SEPARATOR.length - 1;
  return room < 1
    ? truncate(owner, MAX_SESSION_TITLE_LENGTH)
    : `${truncate(projectName, room).trimEnd()}…${TITLE_SEPARATOR}${owner}`;
};

const FORK_MARK = " (fork)";

/**
 * The title a fork takes from its source: the source's title and "(fork)",
 * the source's title cut with an ellipsis when both exceed the bound. A fork
 * of a fork keeps its source's title.
 */
export const forkSessionTitle = (sourceTitle: string): string => {
  if (sourceTitle.endsWith(FORK_MARK)) return sourceTitle;
  const whole = `${sourceTitle}${FORK_MARK}`;
  if (whole.length <= MAX_SESSION_TITLE_LENGTH) return whole;
  const room = MAX_SESSION_TITLE_LENGTH - FORK_MARK.length - 1;
  return `${truncate(sourceTitle, room).trimEnd()}…${FORK_MARK}`;
};
