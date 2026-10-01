import { spawn } from "node:child_process";
import console from "node:console";
import { once } from "node:events";
import { lstatSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";

import { runRepositoryGit } from "../lib/process.mjs";

import { isDirectRun, readManifest, repositoryRoot } from "./environment.mjs";

/**
 * `pnpm dev:remote <host>` copies this checkout's tracked files (`git
 * ls-files`, as they are in the working tree) to a fresh release directory
 * on an SSH host, installs the frozen dependencies there and builds the Node
 * and CLI. `<dir>/current` then points at the new release, and the host keeps
 * the newest three releases. It never starts or stops a Node on the host; it
 * prints the command to run one under a dev profile and MAIA_HOME.
 */

/**
 * @typedef {Readonly<{
 *   directory: string;
 *   dryRun: boolean;
 *   host: string;
 * }>} DeployOptions
 */

const usage =
  "Usage: pnpm dev:remote <ssh-host> [--dir <remote directory>] [--dry-run]";
const hostPattern = /^(?!-)[A-Za-z0-9._@-]{1,253}$/u;
const directoryPattern = /^(?!-)[A-Za-z0-9._/~-]{1,200}$/u;
const keptReleases = 3;
/** `<UTC time>Z-<12 hex>` with an optional `-dirty`; the host prunes nothing else. */
const releasePattern = "[0-9]{8}T[0-9]{6}Z-[0-9a-f]{12}(-dirty)?";

/** @param {ReadonlyArray<string>} arguments_ @returns {DeployOptions} */
export const parseDeployArguments = (arguments_) => {
  const [host, ...rest] = arguments_;
  const dryRun = rest.includes("--dry-run");
  const options = rest.filter((token) => token !== "--dry-run");
  const directory =
    options[0] === "--dir" && options.length === 2 ? options[1] : undefined;
  if (
    host === undefined ||
    !hostPattern.test(host) ||
    (options.length > 0 && directory === undefined)
  ) {
    throw new Error(usage);
  }
  const target = directory ?? "maia-dev";
  if (!directoryPattern.test(target) || target.split("/").includes("..")) {
    throw new Error(
      `Invalid remote directory "${target}": use letters, digits, ., _, -, / and ~ without "..".`,
    );
  }
  return { directory: target, dryRun, host };
};

/** @param {string} value */
const shellQuote = (value) => `'${value.replaceAll("'", "'\\''")}'`;

/**
 * Fails before unpacking when the host lacks the pinned toolchain.
 * @param {string} nodeVersion @param {string} pnpmVersion
 */
const toolchainChecks = (nodeVersion, pnpmVersion) => [
  "node_version=$(node --version 2>/dev/null || true)",
  `[ "$node_version" = ${shellQuote(`v${nodeVersion}`)} ] || { echo "The host needs Node ${nodeVersion} on PATH; found \${node_version:-none}." >&2; exit 69; }`,
  "pnpm_version=$(pnpm --version 2>/dev/null || true)",
  `[ "$pnpm_version" = ${shellQuote(pnpmVersion)} ] || { echo "The host needs pnpm ${pnpmVersion} on PATH; found \${pnpm_version:-none}." >&2; exit 69; }`,
];

/**
 * The remote directory as a shell word: relative paths are relative to the
 * SSH login directory, the home.
 * @param {string} directory
 */
export const remoteDirectoryWord = (directory) => {
  if (directory.startsWith("/")) return shellQuote(directory);
  const relativeToHome = directory.startsWith("~/")
    ? directory.slice(2)
    : directory;
  return `"$HOME"/${shellQuote(relativeToHome)}`;
};

/** Unpacks the archive on stdin into a new release and enters it. */
const unpackRelease = () => [
  'target="$base/releases/$release"',
  '[ ! -e "$target" ] || { echo "The host already has release $release." >&2; exit 1; }',
  'mkdir -p "$base/releases"',
  'mkdir -p -m 700 "$base/maia-home"',
  'rm -rf "$target.partial"',
  'mkdir -p "$target.partial"',
  'tar -xzf - -C "$target.partial"',
  'mv "$target.partial" "$target"',
  'cd "$target"',
];

/**
 * Keeps the newest release directories, touching nothing else in releases/
 * except leftovers of interrupted unpacks.
 */
const pruneReleases = () => [
  `ls -1 "$base/releases" | grep -Ex '${releasePattern}' | grep -vx "$release" | sort -r | tail -n +${String(keptReleases)} | while read -r old; do rm -rf "$base/releases/$old"; done`,
  `find "$base/releases" -maxdepth 1 -name '*.partial' -exec rm -rf {} +`,
];

/**
 * The script the host runs: check the pinned toolchain, unpack into a fresh
 * release, install, build, switch `current` and prune. The archive has no
 * Git metadata, so the build takes the source revision from GITHUB_SHA, the
 * same override CI uses.
 * @param {Readonly<{ directory: string; nodeVersion: string; pnpmVersion: string; release: string; revision: string }>} input
 */
export const remoteScript = ({
  directory,
  nodeVersion,
  pnpmVersion,
  release,
  revision,
}) => {
  if (!/^[0-9a-f]{40}$/u.test(revision)) {
    throw new Error("The source revision must be a full commit hash.");
  }
  return [
    "set -eu",
    ...toolchainChecks(nodeVersion, pnpmVersion),
    `base=${remoteDirectoryWord(directory)}`,
    `release=${shellQuote(release)}`,
    ...unpackRelease(),
    "pnpm install --frozen-lockfile --ignore-scripts",
    `GITHUB_SHA=${shellQuote(revision)} pnpm exec turbo run build --filter=@maiaos/node --filter=@maiaos/cli --output-logs=errors-only`,
    'ln -sfn "releases/$release" "$base/current"',
    ...pruneReleases(),
    'echo "Built $release in $base/current"',
  ].join("\n");
};

/** @param {string} root */
export const trackedFiles = (root) => {
  const result = runRepositoryGit({
    arguments: ["ls-files", "-z", "--cached"],
    cwd: root,
    maximumBufferBytes: 64 * 1024 * 1024,
  });
  if (result.status !== 0) throw new Error("git ls-files failed.");
  return result.stdout
    .split("\0")
    .filter((path) => path.length > 0)
    .filter((path) => {
      try {
        lstatSync(join(root, path));
        return true;
      } catch {
        return false;
      }
    });
};

/** @param {string} root */
const sourceRevision = (root) =>
  runRepositoryGit({
    arguments: ["rev-parse", "HEAD"],
    cwd: root,
  }).stdout.trim();

/** @param {string} root @param {string} revision */
const releaseName = (root, revision) => {
  const dirty =
    runRepositoryGit({ arguments: ["status", "--porcelain"], cwd: root }).stdout
      .length > 0;
  const stamp = new Date().toISOString().replaceAll(/[-:]/gu, "").slice(0, 15);
  return `${stamp}Z-${revision.slice(0, 12)}${dirty ? "-dirty" : ""}`;
};

/**
 * Waits for the host, then for tar. tar is always stopped at the end, so a
 * host that stops reading (or an ssh that cannot start) never leaves it
 * blocked on a full pipe.
 * @param {Readonly<{ archive: import("node:child_process").ChildProcess; host: string; remote: import("node:child_process").ChildProcess }>} input
 */
const awaitTransfer = async ({ archive, host, remote }) => {
  /** @type {{ failure?: string }} */
  const archiveState = {};
  const archiveExit = once(archive, "exit");
  archiveExit.catch((/** @type {unknown} */ error) => {
    archiveState.failure = error instanceof Error ? error.message : "unknown";
    remote.kill();
  });
  try {
    const [remoteCode] = /** @type {[number | null]} */ (
      await once(remote, "exit")
    );
    if (archiveState.failure !== undefined) {
      throw new Error(`tar could not start: ${archiveState.failure}`);
    }
    if (remoteCode !== 0) {
      throw new Error(
        `The remote build on ${host} failed (exit ${String(remoteCode)}).`,
      );
    }
    const [archiveCode] = /** @type {[number | null]} */ (await archiveExit);
    if (archiveCode !== 0) throw new Error("tar could not archive the files.");
  } finally {
    archive.kill();
  }
};

/**
 * @param {Readonly<{ environment: Readonly<NodeJS.ProcessEnv>; files: ReadonlyArray<string>; host: string; root: string; script: string }>} input
 */
const streamToHost = ({ environment, files, host, root, script }) => {
  const archive = spawn("tar", ["-czf", "-", "--null", "-T", "-"], {
    cwd: root,
    env: environment,
    stdio: ["pipe", "pipe", "inherit"],
  });
  const remote = spawn("ssh", ["--", host, "sh", "-c", shellQuote(script)], {
    env: environment,
    stdio: ["pipe", "inherit", "inherit"],
  });
  remote.stdin.on("error", () => {
    /* The host stops reading when a check fails; its exit code reports why. */
  });
  archive.stdout.pipe(remote.stdin);
  archive.stdin.end(`${files.join("\0")}\0`);
  return awaitTransfer({ archive, host, remote });
};

/**
 * Release names start with a UTC timestamp, so they sort in creation order.
 * @param {Readonly<{ environment: Readonly<NodeJS.ProcessEnv>; options: DeployOptions; release?: string; root: string }>} input
 */
export const deploy = async ({ environment, options, release: name, root }) => {
  const manifest = readManifest(root);
  const revision = sourceRevision(root);
  const release = name ?? releaseName(root, revision);
  if (!new RegExp(`^${releasePattern}$`, "u").test(release)) {
    throw new Error(`Invalid release name ${release}.`);
  }
  const files = trackedFiles(root);
  const script = remoteScript({
    directory: options.directory,
    nodeVersion: manifest.engines.node,
    pnpmVersion: manifest.packageManager.slice("pnpm@".length),
    release,
    revision,
  });
  console.info(
    `Release ${release}: ${String(files.length)} tracked file(s) to ${options.host}:${options.directory}/releases/${release}`,
  );
  if (options.dryRun) {
    console.info(`Dry run; the host would run:\n${script}`);
    return release;
  }
  await streamToHost({ environment, files, host: options.host, root, script });
  const base = remoteDirectoryWord(options.directory);
  console.info(
    `Run the dev Node on ${options.host} without touching its real ~/.maia:\n  ssh ${options.host}\n  cd ${base}/current && MAIA_HOME=${base}/maia-home node services/node/dist/bin/maia-node.mjs --desktop --profile dev-remote`,
  );
  return release;
};

if (isDirectRun(import.meta.url)) {
  try {
    await deploy({
      environment: process.env,
      options: parseDeployArguments(process.argv.slice(2)),
      root: repositoryRoot,
    });
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
