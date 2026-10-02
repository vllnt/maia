import { Buffer } from "node:buffer";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import process from "node:process";

import { runChecked } from "../lib/process.mjs";

import { repositoryRoot } from "./environment.mjs";

export const CLI_LAUNCHER_SHIM_MARKER = "Maia OS development CLI";

const SOURCE_TREES = [
  "apps/cli/src",
  "packages/agent/src",
  "packages/protocol/src",
  "packages/sdk/src",
];

const SKIP_DIRECTORY_NAMES = new Set([
  ".git",
  ".test-dist",
  "dist",
  "node_modules",
]);

const BUILD_PROJECTS = [
  "packages/protocol/tsconfig.build.json",
  "packages/sdk/tsconfig.build.json",
  "packages/agent/tsconfig.build.json",
  "apps/cli/tsconfig.build.json",
];

const DIST_ENTRYPOINTS = [
  "apps/cli/dist/development/cli.js",
  "packages/agent/dist/index.js",
  "packages/protocol/dist/index.js",
  "packages/sdk/dist/index.js",
];

/** @param {string} root */
export const cliArtifactPath = (root) =>
  join(root, "apps/cli/dist/development/cli.js");

/** @param {string} root */
export const cliLauncherPath = (root) => join(root, "scripts/dev/maia.mjs");

export const DEVELOPMENT_ROOT_VARIABLE = "MAIA_DEV_ROOT";

/** @param {string} directory @returns {boolean} */
const isMaiaCheckout = (directory) => {
  if (!existsSync(cliLauncherPath(directory))) return false;
  try {
    const manifest = /** @type {unknown} */ (
      JSON.parse(readFileSync(join(directory, "package.json"), "utf8"))
    );
    return (
      typeof manifest === "object" &&
      manifest !== null &&
      "name" in manifest &&
      manifest.name === "maia-os"
    );
  } catch {
    return false;
  }
};

/** The innermost checkout around a directory, so a worktree wins over its parent. @param {string} directory @returns {string | undefined} */
const findEnclosingCheckout = (directory) => {
  const current = resolve(directory);
  if (isMaiaCheckout(current)) return current;
  const parent = dirname(current);
  return parent === current ? undefined : findEnclosingCheckout(parent);
};

/**
 * The checkout `maia` builds and runs: `MAIA_DEV_ROOT` when set, else the
 * checkout around the working directory, else the one that installed the shim.
 * @param {Readonly<{ cwd: string; environment: Readonly<Record<string, string | undefined>>; installedRoot: string }>} options
 * @returns {string}
 */
export const resolveDevelopmentRoot = ({ cwd, environment, installedRoot }) => {
  const override = environment[DEVELOPMENT_ROOT_VARIABLE];
  if (override === undefined || override === "") {
    return findEnclosingCheckout(cwd) ?? installedRoot;
  }
  const root = resolve(override);
  if (!isMaiaCheckout(root)) {
    throw new Error(`${DEVELOPMENT_ROOT_VARIABLE} is not a Maia OS checkout.`);
  }
  return root;
};

/** @param {string} directory @param {number} newest @returns {number} */
const newestInDirectory = (directory, newest) => {
  if (!existsSync(directory)) return newest;
  return readdirSync(directory, { withFileTypes: true }).reduce(
    (current, entry) => {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) {
        return SKIP_DIRECTORY_NAMES.has(entry.name) || entry.isSymbolicLink()
          ? current
          : newestInDirectory(path, current);
      }
      if (!entry.isFile() || entry.isSymbolicLink()) return current;
      return Math.max(current, statSync(path).mtimeMs);
    },
    newest,
  );
};

/** @param {string} root @returns {number} */
export const newestCliSourceTime = (root) =>
  SOURCE_TREES.reduce(
    (newest, tree) => newestInDirectory(join(root, tree), newest),
    0,
  );

/** @param {string} root */
export const cliNeedsRebuild = (root) => {
  const newest = newestCliSourceTime(root);
  return DIST_ENTRYPOINTS.some((relative) => {
    const artifact = join(root, relative);
    return !existsSync(artifact) || newest > statSync(artifact).mtimeMs;
  });
};

/** @param {string} root */
export const rebuildCli = (root) => {
  const tsc = join(root, "node_modules/@typescript/native/bin/tsc");
  BUILD_PROJECTS.forEach((project) => {
    runChecked({
      arguments: [tsc, "--project", join(root, project)],
      command: process.execPath,
      cwd: root,
    });
  });
};

/** @param {Readonly<{ nodePath: string; root: string }>} options */
const developmentShim = ({ nodePath, root }) =>
  `#!/bin/sh\n# ${CLI_LAUNCHER_SHIM_MARKER}\nexec ${JSON.stringify(nodePath)} ${JSON.stringify(cliLauncherPath(root))} "$@"\n`;

/** @param {string} path */
export const isDevelopmentShim = (path) => {
  if (!existsSync(path)) return false;
  const content = readFileSync(path, { encoding: "utf8" });
  return (
    Buffer.byteLength(content) <= 4096 &&
    content.includes(CLI_LAUNCHER_SHIM_MARKER)
  );
};

/** @param {Readonly<{ binPath: string; nodePath: string; root: string }>} options */
const writeDevelopmentShim = ({ binPath, nodePath, root }) => {
  mkdirSync(dirname(binPath), { mode: 0o755, recursive: true });
  if (existsSync(binPath) && !isDevelopmentShim(binPath)) {
    renameSync(binPath, `${binPath}.pre-maiaos`);
  }
  writeFileSync(binPath, developmentShim({ nodePath, root }), {
    encoding: "utf8",
    mode: 0o755,
  });
};

/** Where `pnpm dev:cli` installs the `maia` shim. */
export const defaultCliBinDirectory = () => join(homedir(), ".local/bin");

/**
 * How to put the shim's directory on PATH, or undefined when a shell already
 * finds commands there.
 * @param {Readonly<{ binDirectory: string; pathValue: string | undefined }>} options
 * @returns {string | undefined}
 */
export const cliPathAdvice = ({ binDirectory, pathValue }) => {
  const wanted = resolve(binDirectory);
  const onPath = (pathValue ?? "")
    .split(delimiter)
    .some((entry) => entry !== "" && resolve(entry) === wanted);
  return onPath
    ? undefined
    : `${binDirectory} is not on PATH: add export PATH="${binDirectory}:$PATH" to your shell profile, then open a new shell.`;
};

/** @param {Readonly<{ binDirectory?: string; nodePath?: string; root?: string }>} [options] */
export const installDevelopmentCli = ({
  binDirectory = defaultCliBinDirectory(),
  nodePath = process.execPath,
  root = repositoryRoot,
} = {}) => {
  const binPath = join(binDirectory, "maia");
  writeDevelopmentShim({ binPath, nodePath, root });
  return binPath;
};
