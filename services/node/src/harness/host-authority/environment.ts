/**
 * The variables a host-authority harness child may inherit from the Node's
 * environment. Anything else, every `MAIA_*` variable included, stays behind.
 */
const HOST_ENVIRONMENT_KEYS: ReadonlySet<string> = new Set([
  "GH_TOKEN",
  "GITHUB_TOKEN",
  "HOME",
  "LANG",
  "LOGNAME",
  "PATH",
  "SHELL",
  "SSH_AUTH_SOCK",
  "TERM",
  "TMPDIR",
  "TZ",
  "USER",
  "XDG_CACHE_HOME",
  "XDG_CONFIG_HOME",
  "XDG_DATA_HOME",
]);

const MAIA_PREFIX = "MAIA_";

const allowed = (key: string, extra: ReadonlySet<string>): boolean =>
  !key.toUpperCase().startsWith(MAIA_PREFIX) &&
  (HOST_ENVIRONMENT_KEYS.has(key) || key.startsWith("LC_") || extra.has(key));

/**
 * The environment of a host-authority child: the allow-listed variables of
 * `source` that are present, plus the launch-specific `extra` keys the
 * harness needs. Run it as the last filter before a spawn: nothing an SDK or
 * a launch planner added reaches the child unless this list names it. A
 * `MAIA_*` variable never passes, even when `extra` names it.
 */
export const hostAuthorityEnvironment = (
  source: Readonly<Record<string, string | undefined>>,
  extra: ReadonlySet<string> = new Set(),
): Record<string, string> =>
  Object.fromEntries(
    Object.entries(source).flatMap(([key, value]) =>
      value !== undefined && allowed(key, extra) ? [[key, value]] : [],
    ),
  );
