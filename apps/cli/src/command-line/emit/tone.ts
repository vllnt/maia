import type { StatusTone } from "@maiaos/client-core/status-tone";

/**
 * The SGR colour of each status tone, as the web app shows it: green,
 * yellow, red, gray, and none for a status in motion.
 */
const TONE_SGR: Readonly<Record<StatusTone, string | undefined>> = {
  broken: "31",
  busy: undefined,
  "needs-you": "33",
  off: "90",
  ok: "32",
};

/** `text` in its tone's colour when `color` is on; plain otherwise. */
export const toneText = (
  text: string,
  tone: StatusTone,
  color: boolean,
): string => {
  const sgr = TONE_SGR[tone];
  return color && sgr !== undefined ? `\u001B[${sgr}m${text}\u001B[0m` : text;
};

/**
 * Colour is on for a terminal, off for a pipe, JSON or a set `NO_COLOR`
 * (any value but empty, as no-color.org asks).
 */
export const colorOn = (
  json: boolean,
  { noColor }: { readonly noColor?: string },
  { stdoutIsTerminal }: { readonly stdoutIsTerminal?: boolean },
): boolean =>
  stdoutIsTerminal === true &&
  !json &&
  (noColor === undefined || noColor === "");
