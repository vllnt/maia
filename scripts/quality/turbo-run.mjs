import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";

/**
 * Whether a Turborepo run did every task it planned. turbo 2 exits 0 when a
 * signal stops it, with the tasks it never finished left out, so its exit
 * code alone passes a killed run. Its `--summarize` file counts the tasks it
 * ran (`success`), its cache hits (`cached`, apart from `success`) and its
 * failures; `--dry=json` lists the tasks the same arguments plan.
 */

/** @typedef {Readonly<{ passed: boolean; reason?: string }>} RunVerdict */

/**
 * @typedef {Readonly<{
 *   attempted: number;
 *   cached: number;
 *   failed: number;
 *   success: number;
 * }>} Execution
 */

/** The flag that makes turbo write a run summary. */
export const summarizeFlag = "--summarize";

/** @param {unknown} value @returns {value is number} */
const isCount = (value) => Number.isInteger(value) && Number(value) >= 0;

/**
 * The run summaries written at or after `started`, newest first.
 * @param {string} root @param {number} started
 */
const freshSummaries = (root, started) => {
  const directory = join(root, ".turbo", "runs");
  try {
    return readdirSync(directory)
      .filter((name) => name.endsWith(".json"))
      .map((name) => join(directory, name))
      .filter((path) => statSync(path).mtimeMs >= started)
      .toSorted(
        (left, right) => statSync(right).mtimeMs - statSync(left).mtimeMs,
      );
  } catch {
    return [];
  }
};

/**
 * A summary's counts, or undefined when it holds no whole set of them.
 * @param {string} path @returns {Execution | undefined}
 */
const readExecution = (path) => {
  try {
    const summary = /** @type {{ execution?: Record<string, unknown> }} */ (
      JSON.parse(readFileSync(path, "utf8"))
    );
    const execution = summary.execution ?? {};
    const counts = ["attempted", "cached", "failed", "success"].map(
      (key) => execution[key],
    );
    if (!counts.every(isCount)) return;
    const [attempted = 0, cached = 0, failed = 0, success = 0] = counts;
    return { attempted, cached, failed, success };
  } catch {
    return;
  }
};

/**
 * The newest fresh summary's counts; this removes every fresh summary.
 * @param {string} root @param {number} started
 */
const freshExecution = (root, started) => {
  const fresh = freshSummaries(root, started);
  const execution =
    fresh[0] === undefined ? undefined : readExecution(fresh[0]);
  fresh.forEach((path) => {
    rmSync(path, { force: true });
  });
  return execution;
};

/**
 * The number of tasks the run's arguments plan, or undefined when turbo cannot say.
 * @param {Readonly<{ arguments_: ReadonlyArray<string>; command: string; environment: Readonly<NodeJS.ProcessEnv>; root: string }>} run
 */
const plannedTasks = ({ arguments_, command, environment, root }) => {
  const dry = spawnSync(
    command,
    [
      ...arguments_.filter(
        (argument) =>
          argument !== summarizeFlag && !argument.startsWith("--output-logs"),
      ),
      "--dry=json",
    ],
    {
      cwd: root,
      encoding: "utf8",
      env: { ...environment },
      maxBuffer: 256 * 1024 * 1024,
    },
  );
  if (dry.status !== 0) return;
  try {
    const { tasks } = /** @type {{ tasks?: unknown }} */ (
      JSON.parse(dry.stdout)
    );
    return Array.isArray(tasks) ? tasks.length : undefined;
  } catch {
    return;
  }
};

/**
 * The verdict on a turbo run that exited 0 after `started`: it passed when
 * its fresh summary shows every planned task run or cached and none failed.
 * @param {Readonly<{ arguments_: ReadonlyArray<string>; command: string; environment: Readonly<NodeJS.ProcessEnv>; root: string; started: number }>} run
 * @returns {RunVerdict}
 */
export const turboRunVerdict = ({ started, ...run }) => {
  const execution = freshExecution(run.root, started);
  if (execution === undefined) {
    return {
      passed: false,
      reason:
        "turbo wrote no readable run summary, so its tasks may not have finished.",
    };
  }
  const planned = plannedTasks(run);
  if (planned === undefined) {
    return {
      passed: false,
      reason: "turbo could not list the tasks the run plans (--dry=json).",
    };
  }
  const { attempted, cached, failed, success } = execution;
  const done = success + cached;
  if (failed === 0 && attempted === planned && done === planned) {
    return { passed: true };
  }
  return {
    passed: false,
    reason: `turbo exited 0 but finished ${String(done)} of ${String(planned)} planned task(s)${failed === 0 ? "" : `, ${String(failed)} failed`}: a signal may have stopped it.`,
  };
};
