import console from "node:console";
import process from "node:process";

import {
  runChecked,
  runCommand,
  runRepositoryGit,
} from "../../lib/process.mjs";
import {
  expectedPnpmVersion,
  installedPnpmVersion,
  isDirectRun,
  readDesktopRustToolchain,
  readManifest,
  repositoryRoot,
  supportsNodeVersion,
} from "../environment.mjs";

/** @param {Readonly<{ channel: string; components: ReadonlyArray<string>; profile: string }>} toolchain */
export const desktopRustupArguments = (toolchain) => [
  "toolchain",
  "install",
  toolchain.channel,
  "--profile",
  toolchain.profile,
  ...toolchain.components.flatMap((component) => ["--component", component]),
];

/** @param {string} root */
const installDesktopRustToolchain = (root) => {
  const toolchain = readDesktopRustToolchain(root);
  try {
    runChecked({
      arguments: desktopRustupArguments(toolchain),
      command: "rustup",
      cwd: root,
    });
  } catch (error) {
    const detail = error instanceof Error ? `\n${error.message}` : "";
    throw new Error(
      `rustup is required for Maia Desktop; install it from https://rustup.rs and rerun pnpm dev:setup.${detail}`,
    );
  }
};

/**
 * Git on the repository at `root`, never on one that a running Git command
 * exported through GIT_DIR or GIT_COMMON_DIR.
 * @param {ReadonlyArray<string>} arguments_
 * @param {Readonly<{ isolatedGit: boolean; root: string }>} options
 */
const repositoryGit = (arguments_, { isolatedGit, root }) => {
  const result = isolatedGit
    ? runCommand({
        arguments: arguments_,
        command: "git",
        cwd: root,
        isolatedGit,
      })
    : runRepositoryGit({ arguments: arguments_, cwd: root });
  if (result.status !== 0) {
    throw new Error(
      `git ${arguments_.join(" ")} failed: ${result.stderr.trim()}`,
    );
  }
  return result.stdout.trim();
};

/** @param {Readonly<{ isolatedGit?: boolean; root: string }>} options */
export const configureHooks = ({ isolatedGit = false, root }) => {
  const options = { isolatedGit, root };
  repositoryGit(["config", "--local", "core.hooksPath", ".githooks"], options);
  return repositoryGit(
    ["config", "--local", "--get", "core.hooksPath"],
    options,
  );
};

/** @param {string} root */
const assertToolchain = (root) => {
  const manifest = readManifest(root);
  const expectedPnpm = expectedPnpmVersion(manifest);
  const actualPnpm = installedPnpmVersion(root);
  if (!supportsNodeVersion(process.versions.node)) {
    throw new Error(`Node ${manifest.engines.node} is required.`);
  }
  if (actualPnpm !== expectedPnpm) {
    throw new Error(`pnpm ${expectedPnpm} is required; found ${actualPnpm}.`);
  }
};

/** @param {Readonly<{ root?: string }>} [options] */
export const setupRepository = ({ root = repositoryRoot } = {}) => {
  assertToolchain(root);
  installDesktopRustToolchain(root);
  runChecked({
    arguments: ["install", "--frozen-lockfile", "--ignore-scripts"],
    command: "pnpm",
    cwd: root,
  });
  const hooksPath = configureHooks({ root });
  console.info(
    `Node and Rust dependencies are installed; Git hooks use ${hooksPath}.`,
  );
};

if (isDirectRun(import.meta.url)) {
  try {
    setupRepository();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
