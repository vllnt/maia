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
  writeFileSync,
} from "node:fs";
import { findPackageJSON } from "node:module";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import process from "node:process";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import { isDirectRun } from "../dev/environment.mjs";

import {
  ambientCredentials,
  RELEASE_PACKAGES,
  verifyNpmTarballs,
} from "./npm-packages.mjs";

const deadlineMilliseconds = 15_000;
const registry = "https://registry.npmjs.org/";
const installRetries = 16;
const installRetryMilliseconds = 20_000;
const maximumOutputBytes = 64 * 1024;
const failureTailCharacters = 4 * 1024;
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

/**
 * A home with its own registry configuration and no credential, so the
 * install reads nothing from the machine it runs on.
 * @param {string} home
 */
const isolateHome = (home) => {
  const runtime = join(home, "runtime");
  mkdirSync(runtime, { mode: 0o700 });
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
 * A pnpm project that depends on, and overrides, every release package. It
 * clones or copies files: pnpm hard-links them on ext4, and the Node refuses
 * a process host with a second hard link.
 * @param {string} root @param {Record<string, string>} dependencies
 */
export const writeInstallProject = (root, dependencies) => {
  mkdirSync(root);
  writeFileSync(
    join(root, "package.json"),
    `${JSON.stringify({ dependencies, name: "maia-install-check", private: true, version: "0.0.0" })}\n`,
  );
  const overrides = Object.entries(dependencies).map(
    ([id, spec]) => `  ${JSON.stringify(id)}: ${JSON.stringify(spec)}\n`,
  );
  writeFileSync(
    join(root, "pnpm-workspace.yaml"),
    `packageImportMethod: clone-or-copy\noverrides:\n${overrides.join("")}`,
  );
};

/**
 * Runs `pnpm install`, retrying while a fresh release has not reached every
 * registry mirror yet.
 * @param {string} root @param {number} retries
 * @returns {Promise<void>}
 */
export const pnpmInstall = async (root, retries) => {
  // The Node refuses a worker package that group or others can write, so the
  // install must not inherit a runner's umask 002.
  const previousUmask = process.umask(0o022);
  const result = (() => {
    try {
      return spawnSync(
        "pnpm",
        ["install", "--ignore-scripts", `--registry=${registry}`],
        { cwd: root, encoding: "utf8", env: process.env, shell: false },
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
  await pnpmInstall(root, retries - 1);
};

/**
 * Installs the release with pnpm into a new project, from the packed
 * tarballs in `directory` or else from npm, and returns the project root.
 * An install from tarballs also leaves its lockfile in `directory`.
 * @param {Readonly<{ directory: string | undefined; version: string }>} input
 */
const installRelease = async (input) => {
  const home = mkdtempSync(join(tmpdir(), "maia-install-"));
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

/**
 * The end of what a Node that failed wrote, one block per stream: it prints
 * its cause last, and the CI log holds nothing else of it.
 * @param {Readonly<Record<string, string>>} streams
 */
const describeOutput = (streams) =>
  Object.entries(streams)
    .filter(([, text]) => text.trim() !== "")
    .map(
      ([name, text]) =>
        `\n${name}:\n${text.trim().slice(-failureTailCharacters)}`,
    )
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
  const child = spawn(process.execPath, [paths.node, "--desktop", "--json"], {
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
 * Checks that the installed CLI reached a ready Node and that the Node's
 * process resources run in the mode its platform's host provides.
 * @param {CommandResult} result
 * @param {Readonly<{ architecture: string; platform: string }>} runtime
 */
export const verifyReadyStatus = (result, runtime) => {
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
  const expected = expectedProcessResourceMode(runtime);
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

/** @param {{ cli: string, root: string }} paths */
const verifyServing = (paths) => {
  const runtime = { architecture: process.arch, platform: process.platform };
  verifyReadyStatus(
    runCli(paths.cli, ["status", "--json"], paths.root),
    runtime,
  );
  verifyAgentsDetect(
    runCli(paths.cli, ["agents", "detect", "--json"], paths.root),
    runtime,
    runtime.platform === "linux" ? readLandlockAbi() : undefined,
  );
};

/** @param {string} root */
const verifyInstalledLifecycle = async (root) => {
  const paths = installedReleasePaths(root);
  assertInstalledPaths(paths);
  const running = startInstalledNode(paths);
  try {
    await withinDeadline(running.ready, "maia-node readiness");
    verifyServing(paths);
    await shutdownInstalledNode(await connectInstalledSdk(paths.sdk));
    const exit = /** @type {ProcessExit} */ (
      await withinDeadline(running.exit, "maia-node shutdown")
    );
    if (exit.code !== 0 || exit.signal !== null) {
      throw new Error(`maia-node shutdown failed: ${running.stderr()}`);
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
  if (values.version === undefined) throw new Error("Expected --version.");
  const root = await installRelease({
    directory: values.directory,
    version: values.version,
  });
  assertInstalledVersions(root, values.version);
  assertInstalledAgent(root);
  await assertInstalledWorker(root);
  process.stdout.write(`Installed ${values.version} in ${root}.\n`);
  if (values.lifecycle !== true) return;
  process.stdout.write(
    `${JSON.stringify(await verifyInstalledLifecycle(root))}\n`,
  );
};

if (isDirectRun(import.meta.url)) await runCliEntry();
