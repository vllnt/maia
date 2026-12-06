/**
 * How Maia treats a native slash command an executor declares (D-235): one
 * that reads passes through at once, a `mutating` one waits for a person to
 * confirm its preview, and a `refused` one never runs.
 */
export const SESSION_COMMAND_CLASSES = [
  "mutating",
  "read-only",
  "refused",
] as const;

export type SessionCommandClass = (typeof SESSION_COMMAND_CLASSES)[number];

/** What a refused command would change; Maia owns each of these itself. */
export const SESSION_COMMAND_REFUSAL_REASONS = [
  "login",
  "mcp-servers",
  "permissions",
  "working-directory",
] as const;

/** The most commands one executor declares. */
export const MAX_SESSION_COMMANDS = 64;

/** The arguments after the command name, as UTF-8 bytes. */
export const MAX_SESSION_COMMAND_ARGUMENT_BYTES = 4096;

/** The name after the slash, as the harness spells it: `compact` for `/compact`. */
export const SESSION_COMMAND_NAME_PATTERN = /^[a-z][a-z0-9-]{0,31}$/u;

/**
 * A request for a command the Session's executor does not declare, or
 * declares `refused`, fails with this code and names the command. So does a
 * turn whose text is a command the executor declares: commands go through
 * `session.command.*` alone.
 */
export const SESSION_COMMAND_REFUSED_ERROR_CODE =
  "session_command_refused" as const;

/** The command line a turn carries to the executor: `/compact` or `/review focus on tests`. */
export const sessionCommandLine = (
  name: string,
  arguments_?: string,
): string => (arguments_ === undefined ? `/${name}` : `/${name} ${arguments_}`);

/**
 * The first word after a leading slash, read the way a harness reads it:
 * surrounding whitespace ignored and any case, so `  /Compact  now` names
 * `compact`. A word no executor declares is plain text to Maia.
 */
const LINE = /^\/(\S+)(?:\s+(\S[\s\S]*))?$/u;

/**
 * What may surround a command line unseen (D-327), by Unicode property and
 * never by a list: whitespace (`White_Space`, which covers the no-break
 * space, and the BOM) and every `Default_Ignorable_Code_Point`, the code
 * points a renderer shows as nothing. That property holds the zero-width
 * space, joiners and word joiner, the soft hyphen, the invisible operators,
 * the variation selectors and every bidirectional control (`Bidi_Control`),
 * so `/compact` behind a zero-width joiner or a right-to-left override still
 * names `compact`. A format character that shows a mark is text, and so is
 * any of these inside the line: the parser reads past the edges alone.
 */
const LEADING_INVISIBLE = /^[\s\p{Default_Ignorable_Code_Point}]+/u;
const INVISIBLE = /^[\s\p{Default_Ignorable_Code_Point}]$/u;
const CODE_POINT = /[\s\S]/gu;

/**
 * The text without its invisible edges. It finds the trailing edge by code
 * point from the end, since a pattern anchored at the end alone retries
 * from every position and takes quadratic time on a long run of spaces
 * followed by text.
 */
const withoutInvisibleEdges = (text: string): string => {
  const points = text.replace(LEADING_INVISIBLE, "").match(CODE_POINT) ?? [];
  const last = points.findLastIndex((point) => !INVISIBLE.test(point));
  return points.slice(0, last + 1).join("");
};

/** The command a turn's text names, or undefined when the text is not a command line. */
export const parseSessionCommandLine = (text: string) => {
  const match = LINE.exec(withoutInvisibleEdges(text));
  const name = match?.[1]?.toLowerCase();
  if (name === undefined) return;
  const arguments_ = match?.[2];
  return arguments_ === undefined ? { name } : { arguments: arguments_, name };
};
