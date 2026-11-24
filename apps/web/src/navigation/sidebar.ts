/** `Web fixture` as `web-fixture`; a name with no letter or digit stays as given. */
export const projectSlug = (name: string): string =>
  name
    .toLowerCase()
    .replaceAll(/[^\p{L}\p{N}]+/gu, "-")
    .replaceAll(/^-+|-+$/gu, "") || name;

/** Places the sidebar lists with no screen behind them yet: muted, with a tooltip. */
export const OPERATIONS: readonly string[] = ["routines", "inbox", "skills"];

/** The row of the footer that has no screen yet. */
export const AGENTS_ROW = "Your agents";
