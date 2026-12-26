import { createHash } from "node:crypto";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { userInfo } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";

/**
 * The two guards of a run that installs and drives Maia like a user on a
 * machine that also runs a person's own coding agents. `assertSandboxed`
 * refuses an environment whose home, state, cache, config or package-store
 * folder lies outside the run's temporary root, so nothing the run starts
 * writes to the real home. `providerConfigDigest` reads the configuration
 * files of each supported coding-agent CLI under the real home,
 * before and after a run: a run that changed one fails (`changedConfig`).
 */

/**
 * Every variable that names a folder a CLI, the Node, pnpm, npm, Corepack
 * or a coding agent writes to. A run needs HOME; it checks each other one
 * that it holds.
 */
export const SANDBOX_KEYS = [
  "HOME",
  "MAIA_HOME",
  "TMPDIR",
  "XDG_CACHE_HOME",
  "XDG_CONFIG_HOME",
  "XDG_DATA_HOME",
  "XDG_RUNTIME_DIR",
  "XDG_STATE_HOME",
  "PNPM_HOME",
  "COREPACK_HOME",
  "npm_config_cache",
  "npm_config_userconfig",
  "CLAUDE_CONFIG_DIR",
  "CODEX_HOME",
];

/**
 * The path with symbolic links resolved as far as it exists, so a link
 * inside the root that points out of it counts as outside.
 * @param {string} path @returns {string}
 */
const realOf = (path) => {
  const absolute = resolve(path);
  if (existsSync(absolute)) return realpathSync(absolute);
  const parent = dirname(absolute);
  return parent === absolute
    ? absolute
    : join(realOf(parent), relative(parent, absolute));
};

/**
 * Throws, naming each variable, when HOME is missing or one of
 * `SANDBOX_KEYS` resolves outside `root` (the root itself counts as inside).
 * @param {NodeJS.ProcessEnv} environment @param {string} root
 */
export const assertSandboxed = (environment, root) => {
  const base = realOf(root);
  const outside = SANDBOX_KEYS.filter((key) => {
    const value = environment[key];
    if (value === undefined) return key === "HOME";
    const path = realOf(value);
    return path !== base && !path.startsWith(`${base}${sep}`);
  });
  if (outside.length > 0)
    throw new Error(
      `the sandbox refuses to start: ${outside.join(", ")} must name a folder inside its root`,
    );
};

/**
 * The configuration files of each supported coding-agent CLI, relative to
 * the home folder: a run that changed one would change how the person's own
 * agents start. Sign-in tokens stay out, since a running agent refreshes its
 * own, and session logs and caches, which change while a person works.
 */
export const PROVIDER_CONFIG = [
  ".claude/settings.json",
  ".codex/config.toml",
  ".gemini/settings.json",
  ".pi/agent/models.json",
  ".pi/agent/settings.json",
];

/**
 * Each provider file's SHA-256, or `absent`, by its path relative to
 * `home`: the real home of the account, never `$HOME`.
 * @param {string} [home] @param {ReadonlyArray<string>} [files]
 * @returns {ReadonlyMap<string, string>}
 */
export const providerConfigDigest = (
  home = userInfo().homedir,
  files = PROVIDER_CONFIG,
) =>
  new Map(
    files.map((file) => {
      const path = join(home, file);
      return [
        file,
        existsSync(path)
          ? createHash("sha256").update(readFileSync(path)).digest("hex")
          : "absent",
      ];
    }),
  );

/**
 * The files whose digest differs between two readings.
 * @param {ReadonlyMap<string, string>} before @param {ReadonlyMap<string, string>} after
 */
export const changedConfig = (before, after) =>
  [...new Set([...before.keys(), ...after.keys()])]
    .filter((file) => before.get(file) !== after.get(file))
    .toSorted();
