import { spawnSync } from "node:child_process";
import console from "node:console";
import { dirname, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import {
  ensureIsolation,
  isolatedCliEnvironment,
} from "../../../scripts/dev/isolation.mjs";

import { channelNamed, writeOverlay } from "./channel-build.mjs";

const desktopRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** A worktree dev build's identifier is this prefix and its profile. */
const WORKTREE_IDENTIFIER_PREFIX = "dev.maia.desktop.worktree.";

/**
 * The Dev channel's look under the worktree's own name and identifier,
 * derived from its profile: `dev.maia.desktop.worktree.dev-<name>-<hex>`.
 * channels.json does not list it, so the shell serves the MAIA_PROFILE and
 * MAIA_HOME this script sets and refuses to start without them. Its single
 * instance lock, data folder and macOS identity are its own, so it runs next
 * to an installed Maia Dev or Maia Nightly and never reaches their Nodes.
 * @param {Readonly<{ name: string; profile: string }>} isolation
 */
export const worktreeChannel = (isolation) => ({
  ...channelNamed("dev"),
  identifier: `${WORKTREE_IDENTIFIER_PREFIX}${isolation.profile}`,
  productName: `Maia Dev (${isolation.name})`,
});

/**
 * Desktop reads MAIA_PROFILE and MAIA_HOME as the CLI does, so it serves the
 * linked worktree's dev profile and Maia home, under the worktree's own app
 * identity. The main checkout has none, and a development build there would
 * reach the person's own Node, so it refuses.
 * @param {Readonly<NodeJS.ProcessEnv>} environment @param {string} [root]
 */
export const development = (
  environment,
  root = resolve(desktopRoot, "../.."),
) => {
  const isolation = ensureIsolation(root);
  if (isolation === undefined) {
    throw new Error(
      "This checkout is not a linked worktree, so a dev Desktop here would serve your own Node. Run `pnpm dev:desktop` in a worktree: `pnpm dev:worktree create <name>`.",
    );
  }
  return {
    channel: worktreeChannel(isolation),
    environment: isolatedCliEnvironment(isolation, environment),
  };
};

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
 * development origin. `overlay` gives the app the worktree's own name and
 * identifier and the Dev icons (`worktreeChannel`), so it never takes an
 * installed app's lock, data folder or Node. The feature goes last before any `--`, so `--features` takes no
 * forwarded argument as a feature name and the arguments after `--` still
 * reach the app.
 * @param {ReadonlyArray<string>} tauriArguments @param {string} overlay
 */
export const tauriDevelopmentArguments = (tauriArguments, overlay) => {
  const split = tauriArguments.indexOf("--");
  const own = split < 0 ? tauriArguments : tauriArguments.slice(0, split);
  const forwarded = split < 0 ? [] : tauriArguments.slice(split);
  return [
    "exec",
    "tauri",
    "dev",
    "--no-dev-server",
    "--config",
    overlay,
    ...own,
    "--features",
    DEV_NODE_EXECUTABLE_FEATURE,
    ...forwarded,
  ];
};

const run = () => {
  const { channel, environment } = development(process.env);
  const result = spawnSync(
    process.platform === "win32" ? "pnpm.cmd" : "pnpm",
    tauriDevelopmentArguments(process.argv.slice(2), writeOverlay(channel)),
    { cwd: desktopRoot, env: environment, stdio: "inherit" },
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
