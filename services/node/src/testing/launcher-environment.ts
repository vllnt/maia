/**
 * The variables a test's fake child gains from its own launch, not from
 * Maia. `/bin/sh` sets `OLDPWD`, `PWD`, `SHLVL` and `_` (macOS's `/bin/sh`
 * is bash and sets `SHLVL` and `_`; Linux's dash does not), and macOS sets
 * `__CF_USER_TEXT_ENCODING` in every Node process as it starts, even with
 * an empty environment.
 */
export const launcherVariables: ReadonlySet<string> = new Set([
  "OLDPWD",
  "PWD",
  "SHLVL",
  "_",
  "__CF_USER_TEXT_ENCODING",
]);

/**
 * The names in a fake child's recorded environment that Maia passed: every
 * name but the launcher's own, sorted.
 */
export const passedVariables = (names: Iterable<string>): readonly string[] =>
  [...names].filter((name) => !launcherVariables.has(name)).toSorted();
