import { LOCAL_NODE_MAX_PROFILE_LENGTH } from "@maiaos/protocol/node-profile";

const PROFILE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/u;

/** What a command line says when a profile name breaks the naming rule. */
export const INVALID_PROFILE_MESSAGE = `Profile names must be 1-${String(LOCAL_NODE_MAX_PROFILE_LENGTH)} ASCII characters, start with an alphanumeric character, and contain only alphanumeric characters, '.', '_', or '-'.`;

/** True when `profile` names a runtime profile a command line may select. */
export const isProfileName = (profile: string): boolean =>
  profile.length <= LOCAL_NODE_MAX_PROFILE_LENGTH &&
  PROFILE_PATTERN.test(profile);

/**
 * The profile a `maia-node` process runs for, resolved once at start and
 * passed down: `given`, its own `--profile` (`ownProfileOption`), else
 * `MAIA_PROFILE` (`variable`), else `default`. Undefined when the selected
 * name breaks the naming rule.
 */
export const selectProfile = (
  given?: string,
  variable?: string,
): string | undefined => {
  const selected =
    given ?? (variable === undefined || variable === "" ? "default" : variable);
  return isProfileName(selected) ? selected : undefined;
};
