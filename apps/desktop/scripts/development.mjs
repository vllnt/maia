import { spawnSync } from "node:child_process";
import console from "node:console";
import { dirname, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const desktopRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/**
 * The one build that may start a Node: `pnpm dev:desktop` enables the Cargo
 * feature that makes Desktop honor MAIA_DESKTOP_NODE_EXECUTABLE. The release
 * builds (`build:native`, `build:app`) never enable it, so a shipped Desktop
 * reads no Node-executable override.
 */
export const DEV_NODE_EXECUTABLE_FEATURE = "dev-node-executable";

/**
 * Tauri development on the built web export: `beforeDevCommand` builds it
 * and Tauri waits for that build, and `--no-dev-server` stops Tauri from
 * serving the export itself, so no listener runs and the window trusts no
 * development origin. The feature goes last before any `--`, so `--features` takes
 * no forwarded argument as a feature name and the arguments after `--` still
 * reach the app.
 * @param {ReadonlyArray<string>} tauriArguments
 */
export const tauriDevelopmentArguments = (tauriArguments) => {
  const split = tauriArguments.indexOf("--");
  const own = split < 0 ? tauriArguments : tauriArguments.slice(0, split);
  const forwarded = split < 0 ? [] : tauriArguments.slice(split);
  return [
    "exec",
    "tauri",
    "dev",
    "--no-dev-server",
    ...own,
    "--features",
    DEV_NODE_EXECUTABLE_FEATURE,
    ...forwarded,
  ];
};

const run = () => {
  const result = spawnSync(
    process.platform === "win32" ? "pnpm.cmd" : "pnpm",
    tauriDevelopmentArguments(process.argv.slice(2)),
    {
      cwd: desktopRoot,
      env: process.env,
      stdio: "inherit",
    },
  );
  if (result.error) throw result.error;
  if (result.signal !== null) {
    throw new Error(`Tauri development exited from signal ${result.signal}.`);
  }
  process.exitCode = result.status ?? 1;
};

if (fileURLToPath(import.meta.url) === resolve(process.argv[1] ?? "")) {
  try {
    run();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
