import { spawnSync } from "node:child_process";
import { lstatSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { stripVTControlCharacters } from "node:util";

/**
 * Whether a Turborepo run did every task it planned. turbo 2 exits 0 when a
 * signal stops it, with the tasks it never finished left out, so its exit
 * code alone passes a killed run. With `--summarize` it writes a run summary
 * and prints its path on stdout (`Summary: <path>`), also when a signal
 * stopped it; the summary counts the tasks it ran (`success`), its cache
 * hits (`cached`, apart from `success`) and its failures. `--dry=json` lists
 * the tasks the same arguments plan, a script a package lacks as a
 * `<NONEXISTENT>` command that the run neither starts nor counts.
 */

/** @typedef {Readonly<{ passed: boolean; reason?: string }>} RunVerdict */

/**
 * @typedef {Readonly<{
 *   cached: number;
 *   failed: number;
 *   success: number;
 * }>} Execution
 */

/** The flag that makes turbo write a run summary. */
export const summarizeFlag = "--summarize";

/** The command `--dry=json` gives a task whose package has no such script. */
const missingScript = "<NONEXISTENT>";

/** @param {unknown} value @returns {value is number} */
const isCount = (value) => Number.isInteger(value) && Number(value) >= 0;

/**
 * The summary path the run printed last, when it names a regular file
 * whose real path lies directly in the root's real `.turbo/runs`: the one
 * file this run owns. turbo colors the line under `FORCE_COLOR` or
 * `--color` and prints real paths, so a symlinked checkout still matches.
 * @param {string} output @param {string} root
 */
const reportedSummary = (output, root) => {
  const lines = stripVTControlCharacters(output);
  const reported = [...lines.matchAll(/^\s*Summary:\s+(\S.*\.json)\s*$/gmu)]
    .map(([, path = ""]) => resolve(root, path))
    .at(-1);
  if (reported === undefined) return;
  try {
    const runs = realpathSync(join(root, ".turbo", "runs"));
    const owned =
      lstatSync(reported).isFile() && dirname(realpathSync(reported)) === runs;
    return owned ? reported : undefined;
  } catch {
    return;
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
    const counts = ["cached", "failed", "success"].map((key) => execution[key]);
    if (!counts.every(isCount)) return;
    const [cached = 0, failed = 0, success = 0] = counts;
    return { cached, failed, success };
  } catch {
    return;
  }
};

/**
 * The arguments that list the run's plan: no summary and no logs, and
 * `--dry=json` before turbo's own `--` pass-through marker.
 * @param {ReadonlyArray<string>} arguments_
 */
const dryArguments = (arguments_) => {
  const kept = arguments_.filter(
    (argument) =>
      argument !== summarizeFlag && !argument.startsWith("--output-logs"),
  );
  const marker = kept.indexOf("--");
  return marker === -1
    ? [...kept, "--dry=json"]
    : [...kept.slice(0, marker), "--dry=json", ...kept.slice(marker)];
};

/**
 * The number of tasks the run's arguments plan that a package has a script
 * for, or undefined when turbo cannot say.
 * @param {Readonly<{ arguments_: ReadonlyArray<string>; command: string; environment: Readonly<NodeJS.ProcessEnv>; root: string }>} run
 */
const plannedTasks = ({ arguments_, command, environment, root }) => {
  const dry = spawnSync(command, dryArguments(arguments_), {
    cwd: root,
    encoding: "utf8",
    env: { ...environment },
    maxBuffer: 256 * 1024 * 1024,
  });
  if (dry.status !== 0) return;
  try {
    const { tasks } = /** @type {{ tasks?: unknown }} */ (
      JSON.parse(dry.stdout)
    );
    if (!Array.isArray(tasks)) return;
    const listed = /** @type {ReadonlyArray<{ command?: unknown }>} */ (tasks);
    return listed.filter(({ command }) => command !== missingScript).length;
  } catch {
    return;
  }
};

/**
 * The verdict on a turbo run from its exit status and stdout. It passed
 * when turbo exited 0 and the summary it reported shows every planned task
 * run or cached and none failed. It removes the reported summary, whatever
 * the outcome, and leaves other runs' summaries.
 * @param {Readonly<{ arguments_: ReadonlyArray<string>; command: string; environment: Readonly<NodeJS.ProcessEnv>; output: string; root: string; status: number | null }>} run
 * @returns {RunVerdict}
 */
export const turboRunVerdict = ({ output, status, ...run }) => {
  const path = reportedSummary(output, run.root);
  const execution = path === undefined ? undefined : readExecution(path);
  if (path !== undefined) rmSync(path, { force: true });
  if (status !== 0) return { passed: false };
  if (execution === undefined) {
    return {
      passed: false,
      reason:
        "turbo reported no readable run summary in .turbo/runs, so its tasks may not have finished.",
    };
  }
  const planned = plannedTasks(run);
  if (planned === undefined) {
    return {
      passed: false,
      reason: "turbo could not list the tasks the run plans (--dry=json).",
    };
  }
  const { cached, failed, success } = execution;
  const done = success + cached;
  if (failed === 0 && done === planned) return { passed: true };
  return {
    passed: false,
    reason: `turbo exited 0 but finished ${String(done)} of ${String(planned)} planned task(s)${failed === 0 ? "" : `, ${String(failed)} failed`}: a signal may have stopped it.`,
  };
};
