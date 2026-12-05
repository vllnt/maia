declare const MAIA_CLI_COMMIT: string | undefined;

/** The full source commit a release build embeds; development builds have none. */
export const cliBuildCommit = (): string | undefined =>
  typeof MAIA_CLI_COMMIT === "string" &&
  /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u.test(MAIA_CLI_COMMIT)
    ? MAIA_CLI_COMMIT
    : undefined;
