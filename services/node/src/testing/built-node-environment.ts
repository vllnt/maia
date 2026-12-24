import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * The `config.toml` of every built Node a test starts. `compile_cache = false`
 * keeps the Node from writing a cache to the real state folder. The Node reads
 * the host's live load, memory and disk before it admits a Session, so on a
 * busy machine it would refuse a test's Session as saturated:
 * `headroom_enabled = false` turns that off. `session/admission/gate.test.ts`
 * proves the refusal itself against a fake host.
 */
export const builtNodeConfig =
  "[node]\ncompile_cache = false\nheadroom_enabled = false\n";

/** `builtNodeConfig` with `runtime.root`, when the test gives one. */
export const builtNodeConfigWith = (runtimeRoot?: string): string =>
  runtimeRoot === undefined
    ? builtNodeConfig
    : `${builtNodeConfig}\n[runtime]\nroot = ${JSON.stringify(runtimeRoot)}\n`;

/**
 * Writes `builtNodeConfig` as the `config.toml` of the Maia home `home`,
 * creating the folder, and returns `home`. A built Node started with
 * `MAIA_HOME` set to it reads no setting from the developer's own
 * `~/.maia/config.toml`. `runtimeRoot` sets `runtime.root`: the Node, and
 * the CLI that reads the same home, keep every file of a profile under
 * `<runtimeRoot>/<hash>/`, and in test mode the Node runs its test runtime.
 */
export const writeBuiltNodeHome = (
  home: string,
  runtimeRoot?: string,
): string => {
  mkdirSync(home, { recursive: true });
  writeFileSync(join(home, "config.toml"), builtNodeConfigWith(runtimeRoot));
  return home;
};

/**
 * The environment entry every test that starts the built Node passes: its
 * `MAIA_HOME`, written by `writeBuiltNodeHome` with the optional
 * `runtime.root`. Where a test sets `HOME`, `join(HOME, ".maia")` keeps the
 * home the Node would use anyway.
 */
export const builtNodeHomeEnvironment = (home: string, runtimeRoot?: string) =>
  ({ ["MAIA_HOME"]: writeBuiltNodeHome(home, runtimeRoot) }) as const;

/**
 * How a test reads a built Node's database: a connection that cannot write
 * and waits up to 10 seconds while the Node starts, stops or recovers its log
 * after a kill. Without the wait, a read that opens in that window fails at
 * once with a lock error.
 */
export const builtNodeReader = { readOnly: true, timeout: 10_000 } as const;

/**
 * A Maia home in a new temporary folder, written by `writeBuiltNodeHome`, with
 * the environment that points a built Node at it.
 */
export const uncachedNodeHome = () => {
  const home = writeBuiltNodeHome(
    mkdtempSync(join(tmpdir(), "maia-node-uncached-")),
  );
  return {
    environment: { ...process.env, ["MAIA_HOME"]: home },
    remove: () => {
      rmSync(home, { force: true, recursive: true });
    },
  };
};
