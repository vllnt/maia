/**
 * One word per state, used by every screen that names one: the Sessions
 * panel, Workspace Home, the Inbox, notices, the launcher and the Agent
 * lists. A screen imports the word from here instead of writing its own,
 * and the copy lint (`scripts/product-copy/product-copy.ts`) fails on each retired
 * synonym below, naming the word to use. The module imports nothing, so a
 * route that must not reach the SDK (the preview route) can still use it.
 */

/** A Session's or an Agent's state as a badge or a group heading. */
export const STATE_WORDS = {
  /** It stopped and its turn did not finish. */
  failed: "Failed",
  /** Its work ended (the Node marked it done or ended); the Inbox keeps "Done" for cleared items. */
  finished: "Finished",
  /** It waits on a person: a question, an approval or a plan. */
  needsYou: "Needs you",
  /** Its turn finished and it waits for the next message. */
  ready: "Ready",
  /** A turn runs now. */
  working: "Working",
} as const;

/** What a Session says once the Node stopped retrying its relaunch after a restart; a resume starts it again. */
export const RECOVERY_STOPPED = "Recovery stopped";

/** The sentence form of Failed, after the name: "Fix the flaky test failed". */
export const FAILED_VERB = "failed";

/** A retired synonym, the word that replaces it, and where the lint looks for it. */
export type RetiredWord = {
  readonly pattern: RegExp;
  readonly use: string;
};

/**
 * Words a screen no longer uses for a state or a concept, each with its
 * replacement. A phrase matches anywhere in a string. A bare label matches
 * as the whole string and in its capitalised form: the lint stops "Idle"
 * the badge, and leaves the status key "idle" and prose such as "the
 * updater sits idle" alone.
 */
export const RETIRED_WORDS: readonly RetiredWord[] = [
  {
    pattern: /stopped on an error/iu,
    use: `"${STATE_WORDS.failed}" as a badge, or "<name> ${FAILED_VERB}" as a sentence`,
  },
  {
    pattern: /ready for your next message/iu,
    use: `"${STATE_WORDS.ready}"`,
  },
  { pattern: /^(?:Idle|IDLE)(?: Sessions)?$/u, use: `"${STATE_WORDS.ready}"` },
  { pattern: /^Done Sessions$/u, use: `"${STATE_WORDS.finished}"` },
  { pattern: /^Running Sessions$/u, use: `"${STATE_WORDS.working}"` },
  { pattern: /\badd agent\b/iu, use: `"New Agent"` },
  { pattern: /\borganisation\b/iu, use: `"Workspace"` },
];

/** The retired word in `text` and its replacement, if `text` uses one. */
export const retiredWordOf = (text: string): RetiredWord | undefined => {
  const trimmed = text.trim();
  return trimmed === ""
    ? undefined
    : RETIRED_WORDS.find(({ pattern }) => pattern.test(trimmed));
};

/**
 * The whole of a line a row may cut off, for its tooltip: the line, then
 * the Node's own words on a line of their own when it gave any. A row cut
 * to "Failed: the Node was busy" keeps that line on hover, with the cause
 * under it, never the cause alone.
 */
export const hoverTextOf = (line: string, detail?: string): string =>
  [line, detail]
    .filter((part) => part !== undefined && part.trim() !== "")
    .filter((part, index, parts) => parts.indexOf(part) === index)
    .join("\n");
