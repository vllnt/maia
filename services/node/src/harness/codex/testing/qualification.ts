import { execFile as execFileCallback } from "node:child_process";
import { promisify } from "node:util";

export const execFile = promisify(execFileCallback);

/**
 * Decoy qualification of Maia's Codex worker profiles against the real Codex
 * sandbox (`codex sandbox`, no sign-in, no model call). It runs on macOS when
 * MAIA_NODE_QUALIFY_CODEX names the approved `codex` binary; elsewhere the
 * suite skips, and the Linux hard tier keeps its own host checks.
 */
export const codex = process.env.MAIA_NODE_QUALIFY_CODEX;

export const git = (cwd: string, ...arguments_: string[]) =>
  execFile("/usr/bin/git", arguments_, {
    cwd,
    env: Object.fromEntries([
      ["GIT_CONFIG_GLOBAL", "/dev/null"],
      ["GIT_CONFIG_NOSYSTEM", "1"],
      ["HOME", "/var/empty"],
      ["PATH", "/usr/bin:/bin"],
    ]),
  });

/** `codex sandbox` starts per probe, and macOS Git's first lookup takes seconds. */
export const PROBE_TIMEOUT = 60_000;
