import { spawn, spawnSync } from "node:child_process";
import process from "node:process";

import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";

const windowsTreeKillDeadlineMilliseconds = 5000;

/**
 * @typedef {Readonly<{
 *   arguments: ReadonlyArray<string>;
 *   command: string;
 *   cwd: string;
 *   deadlineMilliseconds: number;
 *   environment: NodeJS.ProcessEnv;
 *   stdio: "ignore" | "inherit";
 * }>} BoundedProcessOptions
 */

/**
 * @typedef {Readonly<{ timedOut: true }> | Readonly<{
 *       code: number | null;
 *       signal: NodeJS.Signals | null;
 *       timedOut: false;
 *     }>} BoundedProcessResult
 */

/** @type {BoundedProcessResult} */
const timedOutResult = { timedOut: true };

/** @param {import("node:child_process").ChildProcess} child */
const killProcessTree = (child) => {
  if (child.exitCode !== null || child.signalCode !== null) return;
  if (child.pid === undefined) {
    throw new Error("The bounded process has no process identifier.");
  }

  if (process.platform === "win32") {
    const result = spawnSync(
      "taskkill",
      ["/pid", String(child.pid), "/T", "/F"],
      {
        stdio: "ignore",
        timeout: windowsTreeKillDeadlineMilliseconds,
        windowsHide: true,
      },
    );
    if (result.error !== undefined) throw result.error;
    if (result.status !== 0 && child.exitCode === null) {
      throw new Error("Windows could not terminate the bounded process tree.");
    }
    return;
  }

  try {
    process.kill(-child.pid, "SIGKILL");
  } catch (error) {
    if (Predicate.isObject(error) && error.code === "ESRCH") return;
    throw error;
  }
};

/** @param {BoundedProcessOptions} options */
const spawnOwnedProcess = (options) =>
  spawn(options.command, [...options.arguments], {
    cwd: options.cwd,
    detached: process.platform !== "win32",
    env: options.environment,
    stdio: options.stdio,
    windowsHide: true,
  });

/** @type {(options: BoundedProcessOptions) => Effect.Effect<BoundedProcessResult, Error>} */
const waitForOwnedProcess = (options) =>
  Effect.callback((resume) => {
    const child = spawnOwnedProcess(options);

    /** @param {Error} error */
    const onError = (error) => {
      child.off("exit", onExit);
      resume(Effect.fail(error));
    };
    /** @param {number | null} code @param {NodeJS.Signals | null} signal */
    const onExit = (code, signal) => {
      child.off("error", onError);
      /** @type {BoundedProcessResult} */
      const result = { code, signal, timedOut: false };
      resume(Effect.succeed(result));
    };

    child.once("error", onError);
    child.once("exit", onExit);

    return Effect.sync(() => {
      child.off("error", onError);
      child.off("exit", onExit);
      killProcessTree(child);
    });
  });

/**
 * Runs a subprocess in an owned process tree and interrupts that whole tree
 * when its deadline wins.
 *
 * @type {(options: BoundedProcessOptions) => Effect.Effect<BoundedProcessResult, Error>}
 */
export const runBoundedProcess = (options) =>
  waitForOwnedProcess(options).pipe(
    Effect.timeoutOrElse({
      duration: options.deadlineMilliseconds,
      orElse: () => Effect.succeed(timedOutResult),
    }),
  );
