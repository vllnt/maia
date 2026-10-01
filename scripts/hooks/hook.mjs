import console from "node:console";
import { performance } from "node:perf_hooks";

/**
 * The shared frame of every Git hook check: step timings, one line on
 * success, and each failure with its fix and the way to skip once.
 */

/**
 * A step's outcome. `notes` say what it left unchecked and why; they print
 * whether the hook passes or fails.
 * @typedef {Readonly<{
 *   fix?: string;
 *   name: string;
 *   notes?: ReadonlyArray<string>;
 *   problems: ReadonlyArray<string>;
 *   seconds: number;
 * }>} StepResult
 */

/**
 * @typedef {Readonly<{
 *   steps: ReadonlyArray<StepResult>;
 *   summary: string;
 * }>} HookOutcome
 */

/** A step slower than this shows its time on success. */
const slowStepSeconds = 1;

/** @param {number} seconds */
export const formatSeconds = (seconds) => `${seconds.toFixed(1)}s`;

/**
 * @param {string} name
 * @param {() => Promise<Readonly<{ fix?: string; notes?: ReadonlyArray<string>; problems: ReadonlyArray<string> }>>} run
 * @returns {Promise<StepResult>}
 */
export const timeStep = async (name, run) => {
  const started = performance.now();
  const result = await run();
  return { ...result, name, seconds: (performance.now() - started) / 1000 };
};

/** @param {ReadonlyArray<StepResult>} steps */
const slowSteps = (steps) =>
  steps
    .filter(({ seconds }) => seconds >= slowStepSeconds)
    .map(({ name, seconds }) => `${name} ${formatSeconds(seconds)}`);

/**
 * The lines a hook prints: one line on success, each failing step's problems
 * and fix otherwise.
 * @param {string} hook @param {HookOutcome} outcome @param {number} seconds
 * @returns {Readonly<{ lines: ReadonlyArray<string>; passed: boolean }>}
 */
export const renderOutcome = (hook, { steps, summary }, seconds) => {
  const failed = steps.filter(({ problems }) => problems.length > 0);
  const slow = slowSteps(steps);
  const notes = steps.flatMap(({ name, notes: stepNotes = [] }) =>
    stepNotes.map((note) => `${hook}: ${name}: ${note}`),
  );
  if (failed.length === 0) {
    const timing = slow.length > 0 ? `; ${slow.join(", ")}` : "";
    return {
      lines: [
        `${hook}: ${summary} in ${formatSeconds(seconds)}${timing}`,
        ...notes,
      ],
      passed: true,
    };
  }
  return {
    lines: [
      ...notes,
      ...failed.flatMap(({ fix, name, problems }) => [
        `${hook}: ${name} failed`,
        ...problems.map((problem) => `  ${problem}`),
        ...(fix === undefined ? [] : [`  Fix: ${fix}`]),
      ]),
      `${hook}: ${String(failed.length)} of ${String(steps.length)} check(s) failed in ${formatSeconds(seconds)}.`,
    ],
    passed: false,
  };
};

/** @param {string} hook */
export const skipHint = (hook) =>
  hook === "pre-push"
    ? "Skip once: git push --no-verify, or MAIA_SKIP_HOOKS=1 git push. CI still runs these checks."
    : "Skip once: git commit --no-verify, or MAIA_SKIP_HOOKS=1 git commit.";

/**
 * Runs a hook's checks and returns its exit code.
 * @param {string} hook
 * @param {() => Promise<HookOutcome>} run
 */
export const runHook = async (hook, run) => {
  const started = performance.now();
  try {
    const outcome = await run();
    const seconds = (performance.now() - started) / 1000;
    const { lines, passed } = renderOutcome(hook, outcome, seconds);
    const write = passed ? console.info : console.error;
    write([...lines, ...(passed ? [] : [skipHint(hook)])].join("\n"));
    return passed ? 0 : 1;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`${hook}: ${message}\n${skipHint(hook)}`);
    return 1;
  }
};
