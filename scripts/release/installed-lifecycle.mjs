import { Buffer } from "node:buffer";
import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { findPackageJSON } from "node:module";
import { homedir, tmpdir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import process from "node:process";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import { parse, stringify } from "yaml";

import { isDirectRun, repositoryRoot } from "../dev/environment.mjs";
import { findSecrets } from "../hooks/staged-guard.mjs";

import {
  ambientCredentials,
  RELEASE_PACKAGES,
  REQUIRED_PNPM_VERSION,
  verifyNpmTarballs,
} from "./npm-packages.mjs";

const deadlineMilliseconds = 15_000;
const registry = "https://registry.npmjs.org/";
const installRetries = 16;
const installRetryMilliseconds = 20_000;
const maximumOutputBytes = 64 * 1024;
const failureTailCharacters = 4 * 1024;
/** A failed detect prints whole Node spans, which can run past 4 KiB each. */
const detectFailureCharacters = 32 * 1024;
const pipeDrainMilliseconds = 1500;
const unavailableExitCode = 69;

/** The release asset that freezes the tree `maia-node release install` builds. */
export const INSTALL_PROJECT = "maia-install.json";

/**
 * Installs a release the way a user does, into an empty project with no npm
 * credential and no install scripts, and checks what got installed: every
 * public package at the release version, and the `maia` it runs. The
 * lifecycle check then starts the installed Node, reaches it through the
 * installed CLI and SDK, and stops it. A checkout without its development
 * dependencies runs this, so Node primitives own it instead of a second
 * release dependency.
 *
 * @typedef {Readonly<{ code: number | null; signal: NodeJS.Signals | null }>} ProcessExit
 * @typedef {Readonly<{ status: number | null; stderr: string; stdout: string }>} CommandResult
 * @typedef {Readonly<{ accepted: boolean; method: string }>} ShutdownResult
 * @typedef {Readonly<{ shutdown: (request: { messageId: string }) => Promise<ShutdownResult> }>} InstalledClient
 * @typedef {Readonly<{ client: InstalledClient }>} InstalledConnection
 * @typedef {Readonly<{ cli: string; node: string; root: string; sdk: string }>} InstalledPaths
 * @typedef {Readonly<{ child: import("node:child_process").ChildProcess; exit: Promise<ProcessExit>; ready: Promise<unknown>; stderr: () => string }>} RunningNode
 */

/** @param {unknown} value @param {string} label */
const requireObject = (value, label) => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new TypeError(`${label} must be an object.`);
  }
  return /** @type {Record<string, unknown>} */ (value);
};

/** @param {string} value @param {string} label */
export const parseLifecycleJson = (value, label) => {
  if (Buffer.byteLength(value, "utf8") > maximumOutputBytes) {
    throw new RangeError(`${label} exceeded its output bound.`);
  }
  try {
    return requireObject(/** @type {unknown} */ (JSON.parse(value)), label);
  } catch (error) {
    throw new TypeError(`${label} did not return bounded JSON.`, {
      cause: error,
    });
  }
};

/** @param {string} root @returns {InstalledPaths} */
export const installedReleasePaths = (root) => {
  const absoluteRoot = resolve(root);
  if (!isAbsolute(root) || root !== absoluteRoot) {
    throw new TypeError(
      "The installed release root must be absolute and normalized.",
    );
  }
  const packageRoot = join(root, "node_modules", "@maiaos");
  return Object.freeze({
    cli: join(packageRoot, "cli", "dist", "bin", "maia.mjs"),
    node: join(packageRoot, "node", "dist", "bin", "maia-node.mjs"),
    root,
    sdk: join(packageRoot, "sdk", "dist", "node", "index.js"),
  });
};

/** @param {InstalledPaths} paths */
const assertInstalledPaths = (paths) => {
  Object.entries(paths)
    .filter(([name]) => name !== "root")
    .forEach(([name, path]) => {
      if (!existsSync(path))
        throw new Error(`Installed ${name} entry is absent.`);
    });
};

/** @param {string} cli @param {readonly string[]} arguments_ @param {string} cwd */
const runCli = (cli, arguments_, cwd) => {
  const result = spawnSync(process.execPath, [cli, ...arguments_], {
    cwd,
    encoding: "utf8",
    env: process.env,
    maxBuffer: maximumOutputBytes,
    shell: false,
    timeout: deadlineMilliseconds,
  });
  if (result.error !== undefined) throw result.error;
  return /** @type {CommandResult} */ (
    Object.freeze({
      status: result.status,
      stderr: result.stderr,
      stdout: result.stdout,
    })
  );
};

/**
 * Checks that every public package installed at `version` and that the
 * installed `maia` and `maia-node` report it.
 * @param {string} root @param {string} version
 */
export const assertInstalledVersions = (root, version) => {
  RELEASE_PACKAGES.forEach(({ id }) => {
    const path = join(root, "node_modules", id, "package.json");
    const manifest = parseLifecycleJson(readFileSync(path, "utf8"), id);
    if (manifest.version !== version) {
      throw new Error(
        `${id} installed ${String(manifest.version)}, not ${version}.`,
      );
    }
  });
  const { cli, node } = installedReleasePaths(root);
  Object.entries({ maia: cli, ["maia-node"]: node }).forEach(([name, bin]) => {
    const reported = runCli(bin, ["--version"], root);
    if (reported.status !== 0 || reported.stdout.trim() !== version) {
      throw new Error(
        `The installed ${name} reported ${reported.stdout.trim()}, not ${version}.`,
      );
    }
  });
};

/** Directories this run created outside the repository, removed when it ends. */
const createdDirectories = /** @type {string[]} */ ([]);

const stickyBit = 0o1000;

/**
 * Whether `directory` or any directory above it has the sticky bit.
 * @param {string} directory
 * @returns {boolean}
 */
const hasStickyAncestor = (directory) => {
  const parent = dirname(directory);
  return (
    (statSync(directory).mode & stickyBit) !== 0 ||
    (parent !== directory && hasStickyAncestor(parent))
  );
};

/**
 * Whether `directory` is an absolute directory that can hold the runtime
 * folder: the process host refuses a read denial under a sticky ancestor, so
 * no directory from it up may be sticky.
 * @param {string | undefined} directory
 * @returns {directory is string}
 */
const isUnshared = (directory) => {
  try {
    return (
      directory !== undefined &&
      isAbsolute(directory) &&
      statSync(directory).isDirectory() &&
      !hasStickyAncestor(realpathSync(directory))
    );
  } catch {
    return false;
  }
};

/**
 * The private runtime directory for an isolated home. The Node's control
 * socket lives under it and a Unix socket path holds about 100 bytes, so on
 * Linux a short folder under the inherited XDG_RUNTIME_DIR (a login session's
 * own, private and not sticky) beats a deep one under a long home. Without a
 * usable inherited one, such as a system unit's none or a sticky /tmp, it sits
 * in the home.
 * @param {string} home
 * @returns {string}
 */
export const runtimeDirectoryFor = (home) => {
  const inherited = process.env.XDG_RUNTIME_DIR;
  if (process.platform === "linux" && isUnshared(inherited)) {
    try {
      const runtime = mkdtempSync(join(inherited, "mi-"));
      createdDirectories.push(runtime);
      return runtime;
    } catch {
      // A directory this run cannot write to leaves the home's own folder.
    }
  }
  const runtime = join(home, "runtime");
  mkdirSync(runtime, { mode: 0o700 });
  return runtime;
};

/** Removes the directories this run created; a failure to remove never masks the run's own result. */
const removeCreatedDirectories = () => {
  createdDirectories.splice(0).forEach((directory) => {
    try {
      rmSync(directory, { force: true, recursive: true });
    } catch {
      // The run's own result matters more than the cleanup.
    }
  });
};

/**
 * A home with its own registry configuration and no credential, so the
 * install reads nothing from the machine it runs on.
 * @param {string} home
 */
const isolateHome = (home) => {
  const runtime = runtimeDirectoryFor(home);
  const npmrc = join(home, ".npmrc");
  writeFileSync(
    npmrc,
    `registry=${registry}\nignore-scripts=true\naudit=false\nfund=false\n`,
    { mode: 0o600 },
  );
  [
    ...ambientCredentials(process.env),
    ...Object.keys(process.env).filter((name) => /^p?npm_config_/iu.test(name)),
  ].forEach((name) => {
    Reflect.deleteProperty(process.env, name);
  });
  Object.assign(process.env, {
    ["HOME"]: home,
    ["NPM_CONFIG_USERCONFIG"]: npmrc,
    ["XDG_CACHE_HOME"]: join(home, ".cache"),
    ["XDG_CONFIG_HOME"]: join(home, ".config"),
    ["XDG_DATA_HOME"]: join(home, ".local", "share"),
    ["XDG_RUNTIME_DIR"]: runtime,
    ["XDG_STATE_HOME"]: join(home, ".local", "state"),
  });
};

/**
 * The dependency spec of a tarball in the project's `tarballs/` folder: a path
 * relative to the project, so the lockfile holds nothing of this machine.
 * @param {string} file
 */
export const tarballSpec = (file) => `file:tarballs/${file}`;

/**
 * Every public package at the release version, from its packed tarball when
 * there is a `directory`: the install-check project depends on these, and
 * the same map overrides the packages' dependencies on each other, so a
 * tarball install never asks npm for a version it does not hold yet.
 * `stageTarballs` puts the tarballs where `tarballSpec` points.
 * @param {Readonly<{ directory: string | undefined; version: string }>} input
 * @returns {Record<string, string>}
 */
export const releaseDependencies = ({ directory, version }) =>
  Object.fromEntries(
    directory === undefined
      ? RELEASE_PACKAGES.map(({ id }) => [id, version])
      : verifyNpmTarballs({ directory, version }).map(({ file, id }) => [
          id,
          tarballSpec(file),
        ]),
  );

/**
 * Copies the packed tarballs of `directory` into the project's `tarballs/`.
 * @param {string} root @param {string} directory
 */
export const stageTarballs = (root, directory) => {
  mkdirSync(join(root, "tarballs"));
  readdirSync(directory)
    .filter((name) => name.endsWith(".tgz"))
    .forEach((name) => {
      copyFileSync(join(directory, name), join(root, "tarballs", name));
    });
};

/**
 * Writes the release asset that freezes the install: the three files of the
 * project pnpm resolved, which hold nothing of this machine, and the pnpm
 * version that ran. The Node's installer writes these files as they are and
 * runs that pnpm with `--frozen-lockfile`, so it installs the tree this
 * check ran.
 * @param {string} root @param {string} directory
 */
export const emitInstallProject = (root, directory) => {
  const version = spawnSync("pnpm", ["--version"], {
    cwd: root,
    encoding: "utf8",
    env: process.env,
    shell: false,
  });
  if (version.status !== 0) throw new Error("pnpm --version failed.");
  const read = (/** @type {string} */ name) =>
    readFileSync(join(root, name), "utf8");
  writeFileSync(
    join(directory, INSTALL_PROJECT),
    `${JSON.stringify({
      files: {
        lockfile: read("pnpm-lock.yaml"),
        packageJson: read("package.json"),
        workspace: read("pnpm-workspace.yaml"),
      },
      format: "maia.release-project/v1",
      pnpm: version.stdout.trim(),
    })}\n`,
  );
};

/**
 * The repository's supply-chain policy that the shipped install keeps: its
 * overrides (the CVE fixes among them), allowBuilds, and the packages exempt
 * from a release age, with Maia's own. It leaves out minimumReleaseAge
 * itself, which would make a publish wait out each young transitive
 * release (an open owner question).
 * @param {Readonly<Record<string, unknown>>} workspace the parsed root pnpm-workspace.yaml
 */
export const shippedPolicy = (workspace) => ({
  allowBuilds: /** @type {Record<string, boolean>} */ (
    workspace.allowBuilds ?? {}
  ),
  minimumReleaseAgeExclude: [
    .../** @type {ReadonlyArray<string>} */ (
      workspace.minimumReleaseAgeExclude ?? []
    ),
    "@maiaos/*",
  ],
  overrides: /** @type {Record<string, string>} */ (workspace.overrides ?? {}),
});

/** The repository's parsed root pnpm-workspace.yaml. */
const rootWorkspace = () => {
  const workspace = /** @type {unknown} */ (
    parse(readFileSync(join(repositoryRoot, "pnpm-workspace.yaml"), "utf8"))
  );
  return /** @type {Record<string, unknown>} */ (workspace);
};

/**
 * A pnpm project that depends on, and overrides, every release package. It
 * clones or copies files: pnpm hard-links them on ext4, and the Node refuses
 * a process host with a second hard link. `packageManager` names the pnpm
 * this check runs. The Node's installer writes this file unchanged, so a
 * newer pnpm (12, installed or through Corepack) runs that exact pnpm
 * instead of failing the Node's version check. `overrides` pins packages the
 * project does not depend on directly too, as the release's own tarballs,
 * beside the repository's own overrides and build and age rules
 * (`shippedPolicy`): the install resolves without a lockfile, so without
 * them a user's tree took the unpatched releases the repository overrides.
 * @param {string} root @param {Record<string, string>} dependencies
 * @param {Record<string, string>} [overrides]
 */
export const writeInstallProject = (
  root,
  dependencies,
  overrides = dependencies,
) => {
  mkdirSync(root);
  writeFileSync(
    join(root, "package.json"),
    `${JSON.stringify({ dependencies, name: "maia-install-check", packageManager: `pnpm@${REQUIRED_PNPM_VERSION}`, private: true, version: "0.0.0" })}\n`,
  );
  const policy = shippedPolicy(rootWorkspace());
  writeFileSync(
    join(root, "pnpm-workspace.yaml"),
    stringify({
      allowBuilds: policy.allowBuilds,
      minimumReleaseAgeExclude: policy.minimumReleaseAgeExclude,
      overrides: { ...policy.overrides, ...overrides },
      packageImportMethod: "clone-or-copy",
    }),
  );
};

/**
 * Runs `pnpm install`, retrying while a fresh release has not reached every
 * registry mirror yet.
 * @param {string} root @param {number} retries
 * @param {NodeJS.ProcessEnv} [environment] pnpm's environment: this process's, unless a caller keeps pnpm's folders elsewhere
 * @returns {Promise<void>}
 */
export const pnpmInstall = async (root, retries, environment = process.env) => {
  // The Node refuses a worker package that group or others can write, so the
  // install must not inherit a runner's umask 002.
  const previousUmask = process.umask(0o022);
  const result = (() => {
    try {
      return spawnSync(
        "pnpm",
        ["install", "--ignore-scripts", `--registry=${registry}`],
        { cwd: root, encoding: "utf8", env: environment, shell: false },
      );
    } finally {
      process.umask(previousUmask);
    }
  })();
  if (result.error !== undefined) throw result.error;
  if (result.status === 0) return;
  const failure = `pnpm install failed: ${result.stderr.trim() || result.stdout.trim()}`;
  if (retries === 0) throw new Error(failure);
  process.stderr.write(`${failure}\nRetrying, ${String(retries)} left.\n`);
  await delay(installRetryMilliseconds);
  await pnpmInstall(root, retries - 1, environment);
};

/**
 * Where the isolated home goes. The Node's process host refuses a launch
 * whose read-denied path has a sticky ancestor such as /tmp, because Landlock
 * rules attach to inodes that exist now and a later file in a shared folder
 * would be unreadable to the worker. So the home sits under the real home,
 * never under /tmp.
 * @returns {string}
 */
const privateTemporaryRoot = () => homedir();

/**
 * Installs the release with pnpm into a new project, from the packed
 * tarballs in `directory` or else from npm, and returns the project root.
 * An install from tarballs also leaves its lockfile in `directory`.
 * @param {Readonly<{ directory: string | undefined; version: string }>} input
 */
const installRelease = async (input) => {
  const home = mkdtempSync(join(privateTemporaryRoot(), "maia-install-"));
  createdDirectories.push(home);
  isolateHome(home);
  const root = join(home, "project");
  writeInstallProject(root, releaseDependencies(input));
  if (input.directory !== undefined) stageTarballs(root, input.directory);
  await pnpmInstall(root, input.directory === undefined ? installRetries : 0);
  if (input.directory !== undefined) emitInstallProject(root, input.directory);
  return root;
};

/** @param {Promise<unknown>} operation @param {string} label */
const withinDeadline = async (operation, label) =>
  Promise.race([
    operation,
    delay(deadlineMilliseconds, undefined, { ref: false }).then(() => {
      throw new Error(`${label} exceeded its deadline.`);
    }),
  ]);

/** @param {import("node:child_process").ChildProcess} child */
const processExit = (child) =>
  new Promise((resolve_) => {
    child.once("exit", (code, signal) => {
      resolve_(Object.freeze({ code, signal }));
    });
  });

/** @param {string} output */
const parseReadyOutput = (output) => {
  if (Buffer.byteLength(output, "utf8") > maximumOutputBytes) {
    throw new RangeError("maia-node readiness exceeded its output bound.");
  }
  const newline = output.indexOf("\n");
  if (newline < 0) return;
  const record = parseLifecycleJson(
    output.slice(0, newline),
    "maia-node readiness",
  );
  if (record.lifecycle !== "ready") {
    throw new Error(
      `maia-node did not report ready:${describeOutput({ stdout: output })}`,
    );
  }
  return record;
};

const WITHHELD_LINE = "[line withheld: it looks like a secret]";

/**
 * Replaces every whole line the commit guard reads as a secret. It runs
 * before any cut, so a token is never shown in part.
 * @param {string} text
 * @returns {string[]}
 */
const safeLines = (text) =>
  text
    .split("\n")
    .map((line) =>
      findSecrets([{ line: 1, path: "", text: line }]).length === 0
        ? line
        : WITHHELD_LINE,
    );

/**
 * The end of what a Node that failed wrote, one block per stream: it prints
 * its cause last, and the CI log holds nothing else of it. Secrets go first;
 * then whole lines from the end fill the bound, so every line stays whole.
 * @param {Readonly<Record<string, string>>} streams
 * @param {number} [limit]
 */
const describeOutput = (streams, limit = failureTailCharacters) =>
  Object.entries(streams)
    .filter(([, text]) => text.trim() !== "")
    .map(([name, text]) => {
      const kept = safeLines(text.trim()).reduceRight(
        (lines, line) =>
          lines.join("\n").length + line.length + 1 <= limit ||
          lines.length === 0
            ? [line, ...lines]
            : lines,
        /** @type {string[]} */ ([]),
      );
      return `\n${name}:\n${kept.join("\n")}`;
    })
    .join("");

/**
 * The end of a stream's text, within the output bound.
 * @param {import("node:stream").Readable | null} stream
 */
const captureTail = (stream) => {
  let text = "";
  stream?.on("data", (chunk) => {
    text = `${text}${Buffer.from(chunk).toString("utf8")}`.slice(
      -maximumOutputBytes,
    );
  });
  return () => text;
};

/**
 * @param {import("node:child_process").ChildProcess} child
 * @param {() => string} describeFailure
 */
const readiness = (child, describeFailure) =>
  new Promise((resolve_, reject) => {
    let output = "";
    child.stdout?.on("data", (chunk) => {
      try {
        output += Buffer.from(chunk).toString("utf8");
        const record = parseReadyOutput(output);
        if (record !== undefined) resolve_(record);
      } catch (error) {
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
    child.once("error", reject);
    // The pipes may still hold the last of its output after `exit`, so wait
    // for `close`; a descendant that keeps them open must not hide the cause.
    child.once("exit", (code, signal) => {
      const report = () => {
        reject(
          new Error(
            `maia-node exited before readiness (${String(code)}, ${String(signal)}).${describeFailure()}`,
          ),
        );
      };
      child.once("close", report);
      void delay(pipeDrainMilliseconds, undefined, { ref: false }).then(report);
    });
  });

/** @param {InstalledPaths} paths @returns {RunningNode} */
export const startInstalledNode = (paths) => {
  const child = spawn(process.execPath, [paths.node, "--json"], {
    cwd: paths.root,
    env: process.env,
    shell: false,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const stderr = captureTail(child.stderr);
  const stdout = captureTail(child.stdout);
  return Object.freeze({
    child,
    exit: /** @type {Promise<ProcessExit>} */ (processExit(child)),
    ready: readiness(child, () =>
      describeOutput({ stderr: stderr(), stdout: stdout() }),
    ),
    stderr,
  });
};

/** @param {string} sdkPath */
const connectInstalledSdk = async (sdkPath) => {
  const sdk = requireObject(
    /** @type {unknown} */ (await import(pathToFileURL(sdkPath).href)),
    "installed SDK module",
  );
  if (typeof sdk.connectNodeApi !== "function") {
    throw new TypeError("The installed SDK has no local-node connector.");
  }
  const connect = /** @type {() => Promise<InstalledConnection>} */ (
    sdk.connectNodeApi
  );
  return connect();
};

/**
 * The process-resource mode a ready Node reports on each platform it ships a
 * process host for: macOS bounds trees cooperatively, Linux in the kernel
 * (cgroup v2).
 */
const processResourceModes = new Map([
  ["darwin-arm64", "macos_cooperative"],
  ["linux-x64", "hard_containment"],
]);

/**
 * Refuses a platform with no process host, so a release never passes the
 * lifecycle check where its Node cannot contain a process tree.
 * @param {Readonly<{ architecture: string; platform: string }>} runtime
 */
export const expectedProcessResourceMode = ({ architecture, platform }) => {
  const mode = processResourceModes.get(`${platform}-${architecture}`);
  if (mode === undefined) {
    throw new Error(
      `The installed lifecycle check has no process host for ${platform}-${architecture}.`,
    );
  }
  return mode;
};

/**
 * The mode a ready Node reports: its platform's, or unavailable on a Linux
 * kernel below the scoped Landlock ABI.
 * @param {Readonly<{ architecture: string; platform: string }>} runtime
 * @param {number | undefined} landlockAbi
 */
const expectedStatusMode = (runtime, landlockAbi) => {
  const mode = expectedProcessResourceMode(runtime);
  if (runtime.platform !== "linux") return mode;
  if (landlockAbi === undefined || !Number.isInteger(landlockAbi)) {
    throw new TypeError("A Linux status check needs the Landlock ABI.");
  }
  return landlockAbi < scopedLandlockAbi ? "unavailable" : mode;
};

/**
 * Below the scoped Landlock ABI the status must say why and what to do.
 * @param {Record<string, unknown>} resources
 * @param {Readonly<{ platform: string }>} runtime
 * @param {number} [landlockAbi]
 */
const verifyOldKernelReason = (resources, runtime, landlockAbi) => {
  if (
    runtime.platform === "linux" &&
    (landlockAbi ?? Infinity) < scopedLandlockAbi &&
    (resources.pressure !== "landlock_scoped_unavailable" ||
      resources.nextStep !== "upgrade_kernel")
  ) {
    throw new Error(
      `Installed CLI status on Landlock ABI ${String(landlockAbi)} reported ${String(resources.pressure)} with next step ${String(resources.nextStep)}, not landlock_scoped_unavailable with upgrade_kernel.`,
    );
  }
};

/**
 * Checks that the installed CLI reached a ready Node and that the Node's
 * process resources run in the mode its platform's host provides. On a Linux
 * kernel below the scoped Landlock ABI the helper refuses every launch, so the
 * Node reports the mode unavailable.
 * @param {CommandResult} result
 * @param {Readonly<{ architecture: string; platform: string }>} runtime
 * @param {number} [landlockAbi] The kernel's ABI; required on Linux.
 */
export const verifyReadyStatus = (result, runtime, landlockAbi) => {
  const envelope = parseLifecycleJson(result.stdout, "maia status");
  const status = requireObject(envelope.result, "maia status result");
  if (
    result.status !== 0 ||
    envelope.ok !== true ||
    status.lifecycle !== "ready"
  ) {
    throw new Error(
      "Installed CLI status did not authenticate to the ready node.",
    );
  }
  const expected = expectedStatusMode(runtime, landlockAbi);
  const resources = requireObject(
    status.processResources,
    "maia status process resources",
  );
  const capability = requireObject(
    resources.capability,
    "maia status process-resource capability",
  );
  if (capability.mode !== expected) {
    throw new Error(
      `Installed CLI status reported process-resource mode ${String(capability.mode)}, not ${expected}.`,
    );
  }
  verifyOldKernelReason(resources, runtime, landlockAbi);
};

/** The scoped Landlock ABI the Linux helper needs for hard containment. */
export const scopedLandlockAbi = 6;

const landlockAbiQuery =
  "import ctypes; l = ctypes.CDLL(None, use_errno=True); f = l.syscall; f.restype = ctypes.c_long; f.argtypes = [ctypes.c_long, ctypes.c_void_p, ctypes.c_size_t, ctypes.c_uint32]; r = f(444, None, 0, 1); print(r if r >= 0 else 0)";

/**
 * The kernel's Landlock ABI, from the syscall the helper makes. The status
 * report does not carry it. A bad answer throws, so no run passes by accident.
 * @returns {number}
 */
export const readLandlockAbi = () => {
  const result = spawnSync(
    "python3",
    ["-I", "-S", "-B", "-c", landlockAbiQuery],
    { encoding: "utf8", shell: false, timeout: deadlineMilliseconds },
  );
  const abi = Number(result.stdout);
  if (
    result.error !== undefined ||
    result.status !== 0 ||
    !Number.isInteger(abi) ||
    abi < 0
  ) {
    throw new Error("The Landlock ABI probe did not print a count.");
  }
  return abi;
};

/**
 * Checks `maia agents detect` against the installed Node. Where the Node
 * contains processes the bundled Skills CLI lists the user folders; on a
 * Linux kernel below the scoped Landlock ABI the helper refuses every launch
 * and the scope reads failed; elsewhere it reads unsupported.
 * @param {CommandResult} result
 * @param {Readonly<{ architecture: string; platform: string }>} runtime
 * @param {number} [landlockAbi] The kernel's ABI; required on Linux.
 */
export const verifyAgentsDetect = (result, runtime, landlockAbi) => {
  const envelope = parseLifecycleJson(result.stdout, "maia agents detect");
  const outer = requireObject(envelope.result, "maia agents detect result");
  const detected = requireObject(outer.result, "maia agents detect payload");
  const scopes = requireObject(detected.scopes, "maia agents detect scopes");
  const user = requireObject(scopes.user, "maia agents detect user scope");
  const contained = expectedProcessResourceMode(runtime) === "hard_containment";
  if (runtime.platform === "linux" && !Number.isInteger(landlockAbi)) {
    throw new TypeError("A Linux agents detect check needs the Landlock ABI.");
  }
  const refused = contained && (landlockAbi ?? Infinity) < scopedLandlockAbi;
  /** @type {{ exit: number, reason: string | undefined, status: string }} */
  let expected = { exit: 70, reason: "unsupported", status: "unavailable" };
  if (refused) {
    expected = { exit: 70, reason: "failed", status: "unavailable" };
  } else if (contained) {
    expected = { exit: 0, reason: undefined, status: "ok" };
  }
  if (
    result.status !== expected.exit ||
    user.status !== expected.status ||
    user.reason !== expected.reason
  ) {
    throw new Error(
      `Installed CLI agents detect reported the user scope ${String(user.status)} ${String(user.reason)} with exit ${String(result.status)}, not ${expected.status} ${String(expected.reason)} with exit ${String(expected.exit)}.`,
    );
  }
};

/** @param {CommandResult} result */
const verifyUnavailableStatus = (result) => {
  const envelope = parseLifecycleJson(result.stderr, "post-shutdown status");
  const error = requireObject(envelope.error, "post-shutdown status error");
  if (
    result.status !== unavailableExitCode ||
    envelope.ok !== false ||
    error.code !== "node_unavailable"
  ) {
    throw new Error("Installed CLI status did not fail closed after shutdown.");
  }
};

/** @param {InstalledConnection} connection */
const shutdownInstalledNode = async (connection) => {
  const result = await connection.client.shutdown({ messageId: randomUUID() });
  if (!result.accepted || result.method !== "node.shutdown") {
    throw new Error("Installed SDK shutdown was not accepted.");
  }
};

/** @param {RunningNode} running */
const cleanupInstalledNode = async (running) => {
  if (running.child.exitCode !== null || running.child.signalCode !== null)
    return;
  running.child.kill("SIGTERM");
  await withinDeadline(running.exit, "maia-node cleanup");
};

const agentProbe = `import { listMaiaAgentProviders } from "@maiaos/agent";
if ((await listMaiaAgentProviders()).length < 1) throw new Error("The installed agent lists no model providers.");`;

const loaderProbe = `import "@earendil-works/pi-ai/bun-oauth";
import "@earendil-works/pi-ai/bedrock-provider";`;

const piScope = "@earendil-works/";

/**
 * Runs an ES module from `cwd`, so its imports resolve as they do for a module
 * there. Nothing reaches the network.
 * @param {string} cwd @param {string} source @param {string} subject
 */
const runProbe = (cwd, source, subject) => {
  const result = spawnSync(
    process.execPath,
    ["--input-type=module", "--eval", source],
    {
      cwd,
      encoding: "utf8",
      env: process.env,
      maxBuffer: maximumOutputBytes,
      shell: false,
      timeout: deadlineMilliseconds,
    },
  );
  if (result.error !== undefined) throw result.error;
  if (result.status !== 0) {
    throw new Error(
      `${subject} did not run:${describeOutput({ stderr: result.stderr })}`,
    );
  }
};

/** @param {string} manifest */
const readManifest = (manifest) =>
  parseLifecycleJson(readFileSync(manifest, "utf8"), manifest);

/**
 * The manifest path of the package `name` as the package at manifest path
 * `from` resolves it.
 * @param {string} name @param {string} from
 */
const manifestOf = (name, from) => {
  const path = findPackageJSON(name, pathToFileURL(from));
  if (path === undefined) throw new Error(`${name} is not installed.`);
  return realpathSync(path);
};

/** @param {Record<string, unknown>} manifest */
const piNames = ({ dependencies }) =>
  Object.keys(requireObject(dependencies ?? {}, "dependencies")).filter(
    (name) => name.startsWith(piScope),
  );

/**
 * Requires each Pi package the agent pins to match its pin, and each Pi
 * dependency of those packages to resolve to the agent's own copy.
 * @param {string} agent the manifest path of the installed agent
 */
const assertPinnedPi = (agent) => {
  const manifest = readManifest(agent);
  const pins = requireObject(manifest.dependencies, agent);
  const copies = new Map(
    piNames(manifest).map((name) => [name, manifestOf(name, agent)]),
  );
  const drift = [...copies].flatMap(([name, path]) => {
    const { dependencies, version } = readManifest(path);
    const unpinned =
      version === pins[name] ? [] : [`${name} is ${String(version)}`];
    const nested = piNames({ dependencies })
      .filter((pi) => manifestOf(pi, path) !== copies.get(pi))
      .map((pi) => `${name} resolves its own ${pi}`);
    return [...unpinned, ...nested];
  });
  if (drift.length > 0) {
    throw new Error(
      `The installed Pi is not the agent's pins: ${drift.join("; ")}.`,
    );
  }
};

/**
 * Checks the agent the CLI loads works in this install, before the release
 * publishes. It imports and lists model providers. Every Pi package it reaches
 * matches its pin. From pi-coding-agent, which runs the model runtime, Pi's
 * sign-in and Bedrock entry points import with their whole import graphs.
 * @param {string} root
 */
export const assertInstalledAgent = (root) => {
  runProbe(root, agentProbe, "The installed @maiaos/agent");
  const agent = manifestOf("@maiaos/agent", join(root, "package.json"));
  assertPinnedPi(agent);
  runProbe(
    dirname(manifestOf(`${piScope}pi-coding-agent`, agent)),
    loaderProbe,
    "The installed Pi sign-in and Bedrock modules",
  );
};

/**
 * @param {import("node:child_process").ChildProcess} child
 * @param {string} reply
 */
const workerReplied = (child, reply) =>
  new Promise((resolve_, reject) => {
    let output = "";
    child.stdout?.on("data", (chunk) => {
      output += Buffer.from(chunk).toString("utf8");
      if (output.includes(reply)) resolve_(output);
    });
    child.once("close", () => {
      reject(new Error(`The worker exited before replying ${reply}.`));
    });
  });

/**
 * The installed worker in its own directory, with the least of this process's
 * environment. The `close` event holds its exit code once its pipes drained.
 * @param {string} root @param {string} workspace
 */
const startWorker = (root, workspace) => {
  const agent = realpathSync(join(root, "node_modules", "@maiaos", "agent"));
  const child = spawn(
    process.execPath,
    [join(agent, "dist", "managed-worker", "main.js")],
    {
      cwd: workspace,
      env: Object.fromEntries(
        ["HOME", "PATH"].map((name) => [name, process.env[name]]),
      ),
      shell: false,
      stdio: ["pipe", "pipe", "pipe"],
    },
  );
  child.stdin.on("error", () => {
    // A worker that already exited reports its own cause.
  });
  return Object.freeze({
    child,
    closed: /** @type {Promise<number | null>} */ (
      new Promise((resolve_) => {
        child.once("close", resolve_);
      })
    ),
    stderr: captureTail(child.stderr),
    stdout: captureTail(child.stdout),
  });
};

/**
 * The `initialize` command with a placeholder credential: initializing opens
 * no connection with it.
 * @param {string} workspace
 */
const initializeCommand = (workspace) => ({
  agentDirectory: join(workspace, "agent"),
  history: [],
  model: "openai-codex/gpt-5.5",
  protocolVersion: 1,
  providerCredential: {
    auth: {
      access: "access",
      accountId: "account",
      expires: Date.now() + 3_600_000,
      refresh: "refresh",
      type: "oauth",
    },
    providerId: "openai-codex",
  },
  requestId: "initialize",
  sessionId: "session",
  type: "initialize",
  workingDirectory: workspace,
});

/**
 * Runs the installed managed worker through `initialize` and `shutdown`: it
 * must reply to both and exit 0.
 * @param {string} root
 */
export const assertInstalledWorker = async (root) => {
  const workspace = mkdtempSync(join(tmpdir(), "maia-worker-"));
  const { child, closed, stderr, stdout } = startWorker(root, workspace);
  const send = (/** @type {Record<string, unknown>} */ command) =>
    child.stdin.write(`${JSON.stringify(command)}\n`);
  try {
    const initialized = workerReplied(child, '"type":"initialized"');
    send(initializeCommand(workspace));
    await withinDeadline(initialized, "worker initialization");
    send({ requestId: "shutdown", type: "shutdown" });
    child.stdin.end();
    const code = await withinDeadline(closed, "worker shutdown");
    if (code !== 0 || !stdout().includes('"type":"shutdown.complete"')) {
      throw new Error(`The worker exited ${String(code)} without completing.`);
    }
  } catch (error) {
    throw new Error(
      `The installed managed worker failed: ${error instanceof Error ? error.message : String(error)}${describeOutput({ stderr: stderr(), stdout: stdout() })}`,
      { cause: error },
    );
  } finally {
    child.kill("SIGKILL");
    rmSync(workspace, { force: true, recursive: true });
  }
};

/**
 * The observability folder the Node writes under the isolated home, by
 * platform, as `profile-paths.ts` resolves it: an absolute XDG_STATE_HOME
 * counts, anything else falls back to the home.
 * @returns {string}
 */
const observabilityRoot = () => {
  const state = process.env.XDG_STATE_HOME;
  return process.platform === "darwin"
    ? join(homedir(), "Library", "Application Support", "Maia", "observability")
    : join(
        state !== undefined && isAbsolute(state)
          ? state
          : join(homedir(), ".local", "state"),
        "maia",
        "observability",
      );
};

/**
 * Where the Node's event journals are and the failed spans in them: they
 * record why a launch fails. The folder is always named, with or without events.
 * @returns {Readonly<{ folder: string; spans: string }>}
 */
const readNodeEvents = () => {
  const root = observabilityRoot();
  try {
    const failed = readdirSync(root)
      .flatMap((name) =>
        readFileSync(join(root, name, "events.ndjson"), "utf8").split("\n"),
      )
      .filter((line) => line.includes('"outcome":"failure"'));
    return {
      folder: root,
      spans: failed.length === 0 ? "no failed span" : failed.join("\n"),
    };
  } catch {
    return { folder: root, spans: "events: not found" };
  }
};

/**
 * A failed agents detect check with what the CLI printed and the Node
 * recorded, so a CI log names the cause. The events folder is a header outside
 * the output bound, so a long run of failed spans never cuts it. The error
 * carries no `cause`: Node would print that original chain unredacted.
 * @param {unknown} error @param {Partial<CommandResult>} result
 * @param {Readonly<{ folder: string; spans: string }>} events
 */
export const explainDetectFailure = (error, result, events) =>
  new Error(
    `${safeLines(error instanceof Error ? error.message : String(error)).join("\n")}\nevents folder: ${safeLines(events.folder).join("\n")}${describeOutput(
      {
        ["CLI stderr"]: result.stderr ?? "",
        ["CLI stdout"]: result.stdout ?? "",
        ["Node events"]: events.spans,
      },
      detectFailureCharacters,
    )}`,
  );

/**
 * A Node that did not stop cleanly, with the end of its stderr, redacted.
 * @param {string} stderr
 */
export const explainShutdownFailure = (stderr) =>
  new Error(`maia-node shutdown failed:${describeOutput({ stderr })}`);

/** @param {{ cli: string, root: string }} paths */
const verifyServing = (paths) => {
  const runtime = { architecture: process.arch, platform: process.platform };
  const landlockAbi =
    runtime.platform === "linux" ? readLandlockAbi() : undefined;
  verifyReadyStatus(
    runCli(paths.cli, ["status", "--json"], paths.root),
    runtime,
    landlockAbi,
  );
  /** @type {Partial<CommandResult>} */
  let detect = {};
  try {
    detect = runCli(paths.cli, ["agents", "detect", "--json"], paths.root);
    verifyAgentsDetect(
      /** @type {CommandResult} */ (detect),
      runtime,
      landlockAbi,
    );
  } catch (error) {
    throw explainDetectFailure(error, detect, readNodeEvents());
  }
};

/**
 * Refuses a machine the installed Node has no process host for, before the
 * Node starts: a release built without a macOS runner carries the linux-x64
 * host alone, so its Node cannot run on macOS and would fail with no cause
 * named.
 * @param {InstalledPaths} paths
 * @param {Readonly<{ architecture: string; platform: string }>} [runtime] This machine's by default.
 */
export const assertInstalledProcessHost = (paths, runtime) => {
  const platform = runtime?.platform ?? process.platform;
  const target = `${platform}-${runtime?.architecture ?? process.arch}`;
  if (!existsSync(join(dirname(paths.node), `maia-process-host-${target}`))) {
    throw new Error(
      `The installed @maiaos/node carries no process host for ${target}, so its Node cannot run on this machine. A release built without a macOS runner ships the linux-x64 host only.`,
    );
  }
};

/** What the bundled CLI's MCP server reads: a handshake and its tool list. */
const mcpHandshake = [
  {
    id: 1,
    jsonrpc: "2.0",
    method: "initialize",
    params: {
      capabilities: {},
      clientInfo: { name: "maia-release-check", version: "0" },
      protocolVersion: "2025-06-18",
    },
  },
  { jsonrpc: "2.0", method: "notifications/initialized" },
  { id: 2, jsonrpc: "2.0", method: "tools/list" },
]
  .map((message) => `${JSON.stringify(message)}\n`)
  .join("");

/**
 * Runs `cli` on this runtime in `cwd`: the returned function takes the
 * arguments and what to write on its stdin.
 * @param {string} cli @param {string} cwd
 */
const bundledCliRunner =
  (cli, cwd) =>
  (/** @type {readonly string[]} */ arguments_, input = "") =>
    spawnSync(process.execPath, [cli, ...arguments_], {
      cwd,
      encoding: "utf8",
      env: process.env,
      input,
      maxBuffer: 16 * 1024 * 1024,
      shell: false,
      timeout: deadlineMilliseconds,
    });

/**
 * @param {string} what
 * @param {import("node:child_process").SpawnSyncReturns<string>} result
 */
const bundledCliFailure = (what, result) =>
  new Error(
    `The Node's bundled maia ${what}.${describeOutput({ stderr: result.stderr, stdout: result.stdout.slice(0, failureTailCharacters) })}`,
  );

/**
 * `mcp --worker` with a private credential file and a closed loopback port:
 * it loads and stops at its first Node request with `node_unavailable`.
 * @param {(arguments_: readonly string[], input?: string) => import("node:child_process").SpawnSyncReturns<string>} run
 * @param {string} cwd
 */
const assertWorkerReachesNode = (run, cwd) => {
  const credential = join(cwd, "worker-credential");
  writeFileSync(credential, "release-check", { mode: 0o600 });
  const worker = run(
    [
      "mcp",
      "--worker",
      "--credential-file",
      credential,
      "--origin",
      "http://127.0.0.1:9",
    ],
    mcpHandshake,
  );
  if (worker.status === 0 || !worker.stderr.includes("node_unavailable")) {
    throw bundledCliFailure(
      "worker MCP did not reach its Node request",
      worker,
    );
  }
};

/**
 * Runs the CLI bundle a Node install carries, with no Node to reach: its
 * `--version` prints `version`; `mcp` answers the handshake, lists its tools
 * and exits 0 when its input ends; `mcp --worker` loads and stops at its
 * first Node request. A module the bundle cannot load fails each of them.
 * @param {string} cli @param {string} version @param {string} cwd
 */
export const assertBundledCli = (cli, version, cwd) => {
  const run = bundledCliRunner(cli, cwd);
  const reported = run(["--version"]);
  if (reported.status !== 0 || reported.stdout.trim() !== version) {
    throw bundledCliFailure(
      `reported ${reported.stdout.trim()}, not ${version}`,
      reported,
    );
  }
  const served = run(["mcp"], mcpHandshake);
  if (
    served.status !== 0 ||
    !served.stdout.includes('"id":1,"result":') ||
    !served.stdout.includes('"id":2,"result":{"tools":[')
  ) {
    throw bundledCliFailure("did not complete an MCP handshake", served);
  }
  assertWorkerReachesNode(run, cwd);
};

/** Fails when an install tree in `modules` holds `@maiaos/cli` anywhere. @param {string} modules */
const assertNoCliInstalled = (modules) => {
  if (
    existsSync(join(modules, "@maiaos", "cli")) ||
    readdirSync(join(modules, ".pnpm")).some((name) =>
      name.startsWith("@maiaos+cli@"),
    )
  ) {
    throw new Error("Installing @maiaos/node alone installed @maiaos/cli.");
  }
};

/**
 * Installs `@maiaos/node` alone in a project of its own under `home`, as
 * pnpm 11 gives each global package its own tree, with every release
 * package pinned as in the full install. The tree must hold no
 * `@maiaos/cli`, and the CLI bundle the Node carries must run there.
 * @param {string} home @param {Readonly<{ directory: string | undefined; version: string }>} input
 */
export const assertNodeAloneRunsItsCli = async (home, input) => {
  const root = join(home, "node-alone");
  const pins = releaseDependencies(input);
  writeInstallProject(
    root,
    { ["@maiaos/node"]: pins["@maiaos/node"] ?? input.version },
    pins,
  );
  if (input.directory !== undefined) stageTarballs(root, input.directory);
  await pnpmInstall(root, input.directory === undefined ? installRetries : 0);
  const modules = join(root, "node_modules");
  assertNoCliInstalled(modules);
  const cli = join(modules, "@maiaos", "node", "dist", "bin", "maia.mjs");
  assertBundledCli(cli, input.version, mkdtempSync(join(home, "cli-")));
};

/** @param {string} root */
const verifyInstalledLifecycle = async (root) => {
  const paths = installedReleasePaths(root);
  assertInstalledPaths(paths);
  assertInstalledProcessHost(paths);
  const running = startInstalledNode(paths);
  try {
    await withinDeadline(running.ready, "maia-node readiness");
    verifyServing(paths);
    await shutdownInstalledNode(await connectInstalledSdk(paths.sdk));
    const exit = /** @type {ProcessExit} */ (
      await withinDeadline(running.exit, "maia-node shutdown")
    );
    if (exit.code !== 0 || exit.signal !== null) {
      throw explainShutdownFailure(running.stderr());
    }
    verifyUnavailableStatus(
      runCli(paths.cli, ["status", "--json"], paths.root),
    );
    return Object.freeze({
      agentsDetect: "passed",
      authenticatedStatus: "passed",
      postShutdown: "node_unavailable",
      shutdown: "accepted",
    });
  } finally {
    await cleanupInstalledNode(running);
  }
};

const runCliEntry = async () => {
  const { values } = parseArgs({
    allowPositionals: false,
    options: {
      directory: { type: "string" },
      lifecycle: { type: "boolean" },
      version: { type: "string" },
    },
  });
  const { directory, lifecycle, version } = values;
  if (version === undefined) throw new Error("Expected --version.");
  try {
    const root = await installRelease({ directory, version });
    assertInstalledVersions(root, version);
    assertInstalledAgent(root);
    await assertInstalledWorker(root);
    await assertNodeAloneRunsItsCli(dirname(root), { directory, version });
    process.stdout.write(`Installed ${version} in ${root}.\n`);
    if (lifecycle !== true) return;
    process.stdout.write(
      `${JSON.stringify(await verifyInstalledLifecycle(root))}\n`,
    );
  } finally {
    removeCreatedDirectories();
  }
};

if (isDirectRun(import.meta.url)) await runCliEntry();
