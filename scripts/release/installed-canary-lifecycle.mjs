import { Buffer } from "node:buffer";
import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import process from "node:process";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import { isDirectRun } from "../dev/environment.mjs";

const deadlineMilliseconds = 15_000;
const maximumOutputBytes = 64 * 1024;
const unavailableExitCode = 69;

/**
 * This verifier runs after a tokenless npm install on a checkout without its
 * development dependencies. Node primitives own this external artifact
 * lifecycle instead of introducing a second release dependency.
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
export const installedCanaryPaths = (root) => {
  const absoluteRoot = resolve(root);
  if (!isAbsolute(root) || root !== absoluteRoot) {
    throw new TypeError(
      "The installed canary root must be absolute and normalized.",
    );
  }
  const packageRoot = join(root, "node_modules", "@maiaos");
  return Object.freeze({
    cli: join(packageRoot, "cli", "dist", "bin", "maia.mjs"),
    node: join(packageRoot, "node", "dist", "bin", "maia-node.mjs"),
    root,
    sdk: join(packageRoot, "sdk", "dist", "node.js"),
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
  if (record.lifecycle !== "ready")
    throw new Error("maia-node did not report ready.");
  return record;
};

/** @param {import("node:child_process").ChildProcess} child */
const readiness = (child) =>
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
    child.once("exit", (code, signal) => {
      reject(
        new Error(
          `maia-node exited before readiness (${String(code)}, ${String(signal)}).`,
        ),
      );
    });
  });

/** @param {InstalledPaths} paths @returns {RunningNode} */
const startInstalledNode = (paths) => {
  const child = spawn(process.execPath, [paths.node, "--desktop", "--json"], {
    cwd: paths.root,
    env: process.env,
    shell: false,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stderr = "";
  child.stderr?.on("data", (chunk) => {
    if (Buffer.byteLength(stderr, "utf8") >= maximumOutputBytes) return;
    stderr += Buffer.from(chunk).toString("utf8");
  });
  return Object.freeze({
    child,
    exit: /** @type {Promise<ProcessExit>} */ (processExit(child)),
    ready: readiness(child),
    stderr: () => stderr,
  });
};

/** @param {string} sdkPath */
const connectInstalledSdk = async (sdkPath) => {
  const sdk = requireObject(
    /** @type {unknown} */ (await import(pathToFileURL(sdkPath).href)),
    "installed SDK module",
  );
  if (typeof sdk.connectLocalNode !== "function") {
    throw new TypeError("The installed SDK has no local-node connector.");
  }
  const connect = /** @type {() => Promise<InstalledConnection>} */ (
    sdk.connectLocalNode
  );
  return connect();
};

/** @param {CommandResult} result */
const verifyReadyStatus = (result) => {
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

/** @param {string} root */
export const verifyInstalledCanaryLifecycle = async (root) => {
  const paths = installedCanaryPaths(root);
  assertInstalledPaths(paths);
  const running = startInstalledNode(paths);
  try {
    await withinDeadline(running.ready, "maia-node readiness");
    verifyReadyStatus(runCli(paths.cli, ["status", "--json"], paths.root));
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
    options: { root: { type: "string" } },
  });
  if (values.root === undefined) throw new Error("Expected --root.");
  process.stdout.write(
    `${JSON.stringify(await verifyInstalledCanaryLifecycle(values.root))}\n`,
  );
};

if (isDirectRun(import.meta.url)) await runCliEntry();
