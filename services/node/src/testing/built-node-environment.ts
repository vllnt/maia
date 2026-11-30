import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * Variables every test that starts the built Node passes. The Node reads the
 * host's live load, memory and disk before it admits a Session, so on a busy
 * machine it would refuse a test's Session as saturated. The refusal itself is
 * proven against a fake host in `session/admission/gate.test.ts`.
 */
export const builtNodeHeadroomEnvironment = {
  ["MAIA_NODE_HEADROOM_ENABLED"]: "false",
} as const;

/**
 * Writes the `config.toml` of an uncached Maia home into `home`, an existing
 * folder: `[node] compile_cache = false` and nothing else, so a built Node
 * started with `MAIA_HOME` set to it writes no cache to the real state folder
 * and reads no setting from the developer's own `~/.maia/config.toml`.
 */
export const writeUncachedNodeHome = (home: string): string => {
  writeFileSync(join(home, "config.toml"), "[node]\ncompile_cache = false\n");
  return home;
};

/**
 * A Maia home whose `config.toml` turns the compile cache off, so a built Node
 * started in it writes no cache to the real state folder. The deprecated
 * `MAIA_NODE_COMPILE_CACHE` variable does the same, but the launcher then
 * warns on stderr, which a test of exact output cannot allow.
 */
export const uncachedNodeHome = () => {
  const home = writeUncachedNodeHome(
    mkdtempSync(join(tmpdir(), "maia-node-uncached-")),
  );
  return {
    environment: { ...process.env, ["MAIA_HOME"]: home },
    remove: () => {
      rmSync(home, { force: true, recursive: true });
    },
  };
};
