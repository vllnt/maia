const sourceRevisionPattern = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u;

/**
 * The commit a release pins through `MAIA_SOURCE_REVISION`, or no value when
 * no release does. A workflow that compiles a commit other than its own (a
 * `workflow_run` job sees the tip of `main` in `GITHUB_SHA`) sets it. A pin
 * that is not a full commit hash fails the build instead of falling through to
 * another revision.
 * @param {Readonly<Record<string, string | undefined>>} environment
 * @returns {string | undefined}
 */
export const pinnedSourceRevision = (environment) => {
  const pin = environment.MAIA_SOURCE_REVISION;
  const isPinned = pin !== undefined && pin !== "";
  if (isPinned && !sourceRevisionPattern.test(pin)) {
    throw new Error("MAIA_SOURCE_REVISION must be a full Git commit hash.");
  }
  return isPinned ? pin : undefined;
};

/**
 * The commit a native helper compiles from: the release pin, else the hosted
 * runner's `GITHUB_SHA`, else the checkout's HEAD.
 * @param {Readonly<Record<string, string | undefined>>} environment
 * @param {() => string} readHead
 */
export const resolveSourceRevision = (environment, readHead) => {
  const hosted = environment.GITHUB_SHA;
  const revision =
    pinnedSourceRevision(environment) ??
    (hosted !== undefined && sourceRevisionPattern.test(hosted)
      ? hosted
      : readHead());
  if (!sourceRevisionPattern.test(revision)) {
    throw new Error("The native process-host source revision is invalid.");
  }
  return revision;
};
