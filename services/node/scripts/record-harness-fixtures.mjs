import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { homedir, hostname, tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { fileURLToPath, URL } from "node:url";

import { isDirectRun } from "../../../scripts/dev/environment.mjs";

import { NEUTRAL_HOSTNAME } from "./harness-fixture-scan.mjs";

/**
 * Records the harness replay fixtures (H3) of the named executors, then
 * redacts and scans them before writing under `src/harness/replay/fixtures`.
 * The recording runs in a clean temporary home under a neutral hostname, so a
 * run holds no login, path, token or hostname of this machine; the real names
 * go to the recorder to redact and scan for them. CI never records: it replays
 * what this wrote.
 *
 * Usage: node services/node/scripts/record-harness-fixtures.mjs [executor-id ...]
 * With no id it records the test executor, which has the one recording adapter
 * on this node.
 */

const serviceRoot = fileURLToPath(new URL("..", import.meta.url));
const recorder = "src/harness/replay/testing/record.test.ts";
const vitest = join(serviceRoot, "node_modules/vitest/vitest.mjs");

/** The clean environment a recording runs in: a temporary home, a neutral host and a neutral user. */
export const cleanEnvironment = (
  /** @type {string} */ home,
  /** @type {ReadonlyArray<string>} */ executors,
) =>
  /** @type {Record<string, string>} */ (
    Object.fromEntries([
      ["HOME", home],
      ["HOSTNAME", NEUTRAL_HOSTNAME],
      ["LOGNAME", "maia"],
      ["MAIA_RECORD_FIXTURES", executors.join(",")],
      ["MAIA_RECORD_HOME", homedir()],
      ["MAIA_RECORD_HOSTNAME", hostname()],
      ["MAIA_RECORD_USER", userInfo().username],
      ["PATH", process.env.PATH ?? ""],
      ["TMPDIR", home],
      ["USER", "maia"],
      ["USERPROFILE", home],
      ["XDG_CACHE_HOME", join(home, ".cache")],
      ["XDG_CONFIG_HOME", join(home, ".config")],
      ["XDG_DATA_HOME", join(home, ".local/share")],
      ["XDG_RUNTIME_DIR", join(home, "run")],
      ["XDG_STATE_HOME", join(home, ".local/state")],
    ])
  );

/** @param {ReadonlyArray<string>} executors */
const record = (executors) => {
  const home = mkdtempSync(join(tmpdir(), "maia-record-"));
  try {
    Object.values(cleanEnvironment(home, executors))
      .filter((value) => value.startsWith(home))
      .forEach((directory) => {
        mkdirSync(directory, { mode: 0o700, recursive: true });
      });
    const result = spawnSync(
      process.execPath,
      [vitest, "run", "--maxWorkers=1", recorder],
      {
        cwd: serviceRoot,
        env: cleanEnvironment(home, executors),
        stdio: "inherit",
      },
    );
    return result.status ?? 1;
  } finally {
    rmSync(home, { force: true, recursive: true });
  }
};

if (isDirectRun(import.meta.url)) {
  const requested = process.argv.slice(2);
  process.exitCode = record(requested.length === 0 ? ["test-echo"] : requested);
}
