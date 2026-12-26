/**
 * The variables a test's fake child gets from its own launch whatever Maia
 * passed, so a test cannot tell whether Maia passed them: `/bin/sh` sets
 * `PWD`, bash (macOS's `/bin/sh`; Linux's dash does not) sets `SHLVL`, and
 * macOS sets `__CF_USER_TEXT_ENCODING` in every Node process as it starts.
 */
export const launcherVariables: ReadonlySet<string> = new Set([
  "PWD",
  "SHLVL",
  "__CF_USER_TEXT_ENCODING",
]);

/**
 * The names in a fake child's recorded environment that Maia passed: every
 * name but the launcher's own and `alsoAdded`, the names a fake's shell
 * adds when it runs a command, sorted.
 */
export const passedVariables = (
  names: Iterable<string>,
  alsoAdded: readonly string[] = [],
): readonly string[] =>
  [...names]
    .filter((name) => !launcherVariables.has(name) && !alsoAdded.includes(name))
    .toSorted();
