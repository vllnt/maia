import { spawnSync } from "node:child_process";
import {
  accessSync,
  constants,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, hostname, tmpdir, userInfo } from "node:os";
import { delimiter, join } from "node:path";
import process from "node:process";
import { fileURLToPath, URL } from "node:url";

import { isDirectRun } from "../../../../scripts/dev/environment.mjs";
import { NEUTRAL_HOSTNAME } from "../harness-fixture-scan.mjs";

/**
 * Records the harness replay fixtures (H3) of the named executors, then
 * redacts and scans them before writing under `src/harness/replay/fixtures`.
 * The recording runs in a clean temporary home under a neutral hostname, so a
 * run holds no login, path, token or hostname of this machine; the real names
 * go to the recorder to redact and scan for them. CI never records: it replays
 * what this wrote.
 *
 * A vendor executor records its real CLI, found on `PATH` and asked for its
 * version alone, against a scripted model on loopback: a recording reads and
 * reaches no model account, key or endpoint of a person or a team. Each
 * recording must replay to itself, with no process, before the recorder
 * writes the file.
 *
 * Usage: node services/node/scripts/harness/record-harness-fixtures.mjs [executor-id ...]
 * With no id it records the test executor.
 */

const serviceRoot = fileURLToPath(new URL("../../", import.meta.url));
const recorder = "src/harness/replay/capture/testing/record.test.ts";
const vitest = join(serviceRoot, "node_modules/vitest/vitest.mjs");

/** The command each process executor's adapter launches. */
export const VENDOR_COMMANDS =
  /** @type {Readonly<Record<string, string>>} */ ({
    ["claude-code"]: "claude",
    ["codex-cli"]: "codex",
    ["maia-agent"]: "maia",
    ["pi"]: "pi",
  });

/** The official `pi` this checkout pins, through the agent package that depends on it. */
const piEntry = fileURLToPath(
  new URL(
    "../../../../packages/agent/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js",
    import.meta.url,
  ),
);

/** What runs `maia agent` for a recording: see the script. */
const maiaAgentEntry = fileURLToPath(
  new URL("harness-maia-agent.mjs", import.meta.url),
);

/** What each staged command runs: this checkout's `maia agent` and its pinned `pi`. */
const STAGED_ENTRIES = /** @type {Readonly<Record<string, string>>} */ ({
  ["maia-agent"]: maiaAgentEntry,
  ["pi"]: piEntry,
});

/**
 * A folder holding the `maia` a `maia-agent` recording launches and the `pi`
 * a `pi` recording launches, first on the recording's `PATH`, so no CLI
 * installed on this host runs in their place.
 * @param {string} home
 * @param {ReadonlyArray<string>} executors
 */
const stageCommands = (home, executors) => {
  const commands = join(home, "commands");
  mkdirSync(commands, { mode: 0o755 });
  executors.forEach((id) => {
    const entry = STAGED_ENTRIES[id];
    if (entry === undefined) return;
    writeFileSync(
      join(commands, VENDOR_COMMANDS[id] ?? id),
      `#!/bin/sh\nexec "${process.execPath}" "${entry}" "$@"\n`,
      { mode: 0o755 },
    );
  });
  return commands;
};

/**
 * @typedef {Readonly<{ executable: string; version: string }>} VendorCli
 */

/** The clean environment a recording runs in: a temporary home, a neutral host and a neutral user. */
export const cleanEnvironment = (
  /** @type {string} */ home,
  /** @type {ReadonlyArray<string>} */ executors,
  /** @type {Readonly<Record<string, VendorCli>>} */ clis = {},
) =>
  /** @type {Record<string, string>} */ (
    Object.fromEntries([
      ["HOME", home],
      ["HOSTNAME", NEUTRAL_HOSTNAME],
      ["LOGNAME", "maia"],
      ["MAIA_RECORD_CLI", JSON.stringify(clis)],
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

/**
 * The real path of the first executable file of a name on a `PATH`: a Node
 * approves a CLI by its real path, and an adapter grants its sandbox that
 * path and no link to it.
 * @param {string} command
 * @param {string} path
 * @returns {string | undefined}
 */
const onPath = (command, path) =>
  path
    .split(delimiter)
    .filter((directory) => directory !== "")
    .map((directory) => join(directory, command))
    .flatMap((candidate) => {
      try {
        accessSync(candidate, constants.X_OK);
        return [realpathSync(candidate)];
      } catch {
        return [];
      }
    })
    .at(0);

/**
 * The vendor CLIs of the named executors that this host has, each with the
 * version it reports. `--version` is the one thing run: it reads no login and
 * reaches no network, and it runs in the clean environment all the same.
 * @param {ReadonlyArray<string>} executors
 * @param {Readonly<Record<string, string>>} environment
 * @param {(executable: string) => string} [versionOf]
 * @returns {Readonly<Record<string, VendorCli>>}
 */
export const vendorClis = (
  executors,
  environment,
  versionOf = (executable) =>
    spawnSync(executable, ["--version"], {
      encoding: "utf8",
      env: environment,
      timeout: 30_000,
    }).stdout,
) =>
  Object.fromEntries(
    executors.flatMap((id) => {
      const command = VENDOR_COMMANDS[id];
      const executable =
        command === undefined
          ? undefined
          : onPath(command, environment.PATH ?? "");
      const version =
        executable === undefined
          ? undefined
          : /\d+\.\d+\.\d+[\w.-]*/u.exec(versionOf(executable))?.[0];
      return executable === undefined || version === undefined
        ? []
        : [[id, { executable, version }]];
    }),
  );

/**
 * The PATH a recording runs on: the staged commands first when the Maia
 * agent or pi records, so the Node launches this checkout's agent and `pi`.
 * @param {string} home
 * @param {ReadonlyArray<string>} executors
 */
const recordingPath = (home, executors) =>
  [
    ...(executors.some((id) => STAGED_ENTRIES[id] !== undefined)
      ? [stageCommands(home, executors)]
      : []),
    process.env.PATH ?? "",
  ].join(delimiter);

/** @param {ReadonlyArray<string>} executors */
const record = (executors) => {
  const home = mkdtempSync(join(tmpdir(), "maia-record-"));
  try {
    const path = recordingPath(home, executors);
    const bare = cleanEnvironment(home, executors);
    Object.values(bare)
      .filter((value) => value.startsWith(home))
      .forEach((directory) => {
        mkdirSync(directory, { mode: 0o700, recursive: true });
      });
    const environment = {
      ...cleanEnvironment(
        home,
        executors,
        vendorClis(executors, { ...bare, ["PATH"]: path }),
      ),
      ["PATH"]: path,
    };
    const result = spawnSync(
      process.execPath,
      [vitest, "run", "--maxWorkers=1", recorder],
      { cwd: serviceRoot, env: environment, stdio: "inherit" },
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
