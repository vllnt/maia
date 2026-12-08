import { spawnSync } from "node:child_process";
import console from "node:console";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

/** @typedef {Readonly<{ installer: string; node: string; pnpmScript: string }>} Build */

const desktopRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repositoryRoot = resolve(desktopRoot, "../..");

/** Where the build leaves the bundle Tauri copies into `Maia.app/Contents/Resources/node-bundle`. */
export const BUNDLE_DIRECTORY = join(
  desktopRoot,
  "src-tauri/target/node-bundle",
);
/** The build's own Maia home: `release install` keeps its tree here, so a rebuild of the same release downloads nothing. */
const WORK_HOME = join(desktopRoot, "src-tauri/target/node-bundle-work/home");

export const BUNDLE_SCHEMA = "maia.desktop-node-bundle/v1";

/** The interpreter inside the installed tree: `release use` pins it, so the selection never points into the app. */
export const TREE_RUNTIME = "runtime/bin/node";

/** The release, the Node.js that runs it, the program that installs it and what the shell reads, inside the bundle. */
export const BUNDLE_FILES = Object.freeze({
  archive: "release.tar.gz",
  installer: "installer/maia-node.mjs",
  installerMain: "installer/maia-node-main.mjs",
  manifest: "manifest.json",
  runtime: "runtime/node",
});

/**
 * The record the shell reads: which version the archive holds and where each
 * part is, relative to the bundle. `interpreter` is relative to the installed
 * version directory.
 * @param {string} version
 */
export const bundleManifest = (version) => ({
  archive: BUNDLE_FILES.archive,
  installer: BUNDLE_FILES.installer,
  interpreter: TREE_RUNTIME,
  runtime: BUNDLE_FILES.runtime,
  schema: BUNDLE_SCHEMA,
  version,
});

/**
 * A `pnpm` that runs the exact pnpm this build runs: `release install` checks
 * the pnpm version the release names, and runs `pnpm` from `PATH` with a
 * home of its own, where a version manager would pick another one.
 * @param {string} node
 * @param {string} pnpmScript
 */
export const pnpmShim = (node, pnpmScript) =>
  /\.[cm]?js$/u.test(pnpmScript)
    ? `#!/bin/sh\nexec '${node}' '${pnpmScript}' "$@"\n`
    : `#!/bin/sh\nexec '${pnpmScript}' "$@"\n`;

/**
 * @param {string} command
 * @param {ReadonlyArray<string>} arguments_
 * @param {import("node:child_process").SpawnSyncOptions} [options]
 */
const run = (command, arguments_, options = {}) => {
  const result = spawnSync(command, arguments_, {
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
    ...options,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(
      `${command} ${arguments_.join(" ")} exited ${String(result.status)}: ${String(result.stdout).slice(-2000)}${String(result.stderr).slice(-2000)}`,
    );
  }
  return String(result.stdout);
};

const requireBuild = () => {
  const node = process.execPath;
  const pinned = readFileSync(
    join(repositoryRoot, ".node-version"),
    "utf8",
  ).trim();
  if (process.version !== `v${pinned}`) {
    throw new Error(
      `The bundle carries the Node.js that runs this script; run it with Node.js ${pinned}, not ${process.version}.`,
    );
  }
  const installer = join(repositoryRoot, "services/node/dist/bin");
  if (!existsSync(join(installer, "maia-node-main.mjs"))) {
    throw new Error(
      "Build the Node first: pnpm turbo run build --filter @maiaos/node.",
    );
  }
  const pnpmScript = process.env.npm_execpath ?? "";
  if (!/pnpm[^/]*$/u.test(pnpmScript) || `${pnpmScript}${node}`.includes("'")) {
    throw new Error(
      "Run this through pnpm (pnpm --filter @maiaos/desktop build:app), so the release installs with the repository's pnpm.",
    );
  }
  return { installer, node, pnpmScript };
};

/** The version a `release install --json` answer names, or why there is none. @param {string} answer */
const installedVersion = (answer) => {
  const parsed =
    /** @type {{ ok?: boolean; result?: { version?: unknown } }} */ (
      JSON.parse(answer)
    );
  const version = parsed.result?.version;
  if (parsed.ok !== true || typeof version !== "string") {
    throw new Error(`release install answered: ${answer.slice(0, 2000)}`);
  }
  return version;
};

/** Installs the release into the build's own Maia home with this checkout's `maia-node`, and returns its version. */
const installRelease = (/** @type {Build} */ build) => {
  const request = process.env.MAIA_DESKTOP_NODE_RELEASE ?? "canary";
  const shims = join(dirname(WORK_HOME), "bin");
  mkdirSync(shims, { recursive: true });
  mkdirSync(WORK_HOME, { mode: 0o700, recursive: true });
  writeFileSync(join(shims, "pnpm"), pnpmShim(build.node, build.pnpmScript), {
    mode: 0o755,
  });
  const program = join(build.installer, "maia-node.mjs");
  const environment = {
    ["HOME"]: process.env.HOME ?? "",
    ["MAIA_HOME"]: WORK_HOME,
    ["PATH"]: `${shims}:/usr/bin:/bin`,
  };
  return installedVersion(
    run(build.node, [program, "release", "install", request, "--json"], {
      env: environment,
    }),
  );
};

/** Copies an executable and keeps it executable. @param {string} from @param {string} to */
const copyExecutable = (from, to) => {
  mkdirSync(dirname(to), { recursive: true });
  copyFileSync(from, to);
  chmodSync(to, 0o755);
};

/** Writes the bundle from the installed tree `tree` of `version`. */
const writeBundle = (
  /** @type {Build} */ build,
  /** @type {string} */ tree,
  /** @type {string} */ version,
) => {
  rmSync(BUNDLE_DIRECTORY, { force: true, recursive: true });
  mkdirSync(join(BUNDLE_DIRECTORY, "installer"), { recursive: true });
  const archive = join(BUNDLE_DIRECTORY, BUNDLE_FILES.archive);
  run("/usr/bin/tar", ["-c", "-z", "-f", archive, "-C", tree, "."]);
  copyExecutable(build.node, join(BUNDLE_DIRECTORY, BUNDLE_FILES.runtime));
  ["maia-node.mjs", "maia-node-main.mjs"].forEach((name) => {
    copyFileSync(
      join(build.installer, name),
      join(BUNDLE_DIRECTORY, "installer", name),
    );
  });
  writeFileSync(
    join(BUNDLE_DIRECTORY, BUNDLE_FILES.manifest),
    `${JSON.stringify(bundleManifest(version), undefined, 2)}\n`,
  );
};

const write = () => {
  const build = requireBuild();
  const version = installRelease(build);
  const tree = join(WORK_HOME, "versions", version);
  copyExecutable(build.node, join(tree, TREE_RUNTIME));
  writeBundle(build, tree, version);
  console.log(`Bundled Maia Node ${version} in ${BUNDLE_DIRECTORY}`);
};

if (fileURLToPath(import.meta.url) === resolve(process.argv[1] ?? "")) {
  try {
    write();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
