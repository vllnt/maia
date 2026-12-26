import { readFileSync, realpathSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

/**
 * The flaky test quarantine (docs/contributing/testing.mdx#flaky-tests): its
 * data file and which failures it excuses. An entry names one test of one
 * file. The test still runs and its failure is still reported, as a warning;
 * through its expiry day the failure does not fail the run. The rules that
 * judge the file are in scripts/quality/test-policy/test-quarantine.mjs.
 */

const here = dirname(fileURLToPath(import.meta.url));
const root = realpathSync(resolve(here, "../../.."));
const quarantineFile = resolve(
  here,
  "../../quality/test-policy/test-quarantine.json",
);

/** Today in UTC, as `YYYY-MM-DD`. */
export const currentDate = () => new Date().toISOString().slice(0, 10);

/** A string field of an entry, trimmed, or "" when it has none. @param {unknown} entry @param {string} name */
export const entryField = (entry, name) => {
  const value =
    typeof entry === "object" && entry !== null
      ? Reflect.get(entry, name)
      : undefined;
  return typeof value === "string" ? value.trim() : "";
};

/**
 * The `entries` of the quarantine file. Throws when the file is missing, is
 * not JSON or holds no list.
 * @param {string} [file]
 * @returns {ReadonlyArray<unknown>}
 */
export const readEntries = (file = quarantineFile) => {
  const { entries } = /** @type {{ entries?: unknown }} */ (
    JSON.parse(readFileSync(file, "utf8"))
  );
  if (!Array.isArray(entries))
    throw new TypeError(`${file} must hold an "entries" list`);
  return /** @type {ReadonlyArray<unknown>} */ (entries);
};

/**
 * The entries of one file that still excuse a failure: through their expiry
 * day. An expired entry excuses nothing, so its test fails again while the
 * check fails.
 * @param {Readonly<{ entries: ReadonlyArray<unknown>; file: string; today: string }>} input
 * @returns {ReadonlyArray<unknown>}
 */
export const activeEntries = ({ entries, file, today }) =>
  entries.filter(
    (entry) =>
      entryField(entry, "file") === file &&
      entryField(entry, "test") !== "" &&
      today <= entryField(entry, "expires"),
  );

/**
 * The entry that excuses a failure of `test` in `file`, or undefined.
 * @param {Readonly<{ entries: ReadonlyArray<unknown>; file: string; test: string; today: string }>} input
 * @returns {unknown}
 */
export const excusingEntry = ({ test, ...scope }) =>
  activeEntries(scope).find((entry) => entryField(entry, "test") === test);

/** Escapes text for a GitHub Actions workflow command. @param {string} text */
export const escapeWorkflowData = (text) =>
  text.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A");

/**
 * The line that reports an excused failure: a GitHub Actions warning, which
 * a terminal shows as plain text. It names the test, the failure, the owner,
 * the work item that fixes it and the expiry.
 * @param {unknown} entry @param {string} failure
 */
export const excusedFailureLine = (entry, failure) => {
  /** @param {string} name */
  const field = (name) => entryField(entry, name);
  return `::warning title=Quarantined test failed::${escapeWorkflowData(
    `${field("file")} > ${field("test")}: ${failure} (quarantined until ${field("expires")}, owner ${field("owner")}, fix ${field("fix")})`,
  )}`;
};

/**
 * @typedef {{ message?: string; stack?: string }} RunnerError
 * @typedef {{ errors?: Array<RunnerError>; note?: string; state: string }} RunnerResult
 * @typedef {{ name: string; suite?: RunnerSuite; type: string }} RunnerSuite
 * @typedef {RunnerSuite & { file: RunnerSuite & { filepath: string }; result?: RunnerResult }} RunnerTask
 */

/**
 * The names from the outermost suite to the task, as Vitest's reports join
 * them with " > ", without the file.
 * @param {RunnerSuite} task @param {RunnerSuite} file
 * @returns {ReadonlyArray<string>}
 */
const testNames = (task, file) =>
  task.suite === undefined || task.suite === file
    ? [task.name]
    : [...testNames(task.suite, file), task.name];

/** The lines of each error of an excused failure that its report keeps. */
const keptErrorLines = 20;

/**
 * Excuses the failure of a quarantined test: it writes each error (its first
 * `keptErrorLines` lines) and the warning through `write`, and marks the test
 * passed, without its errors, so no reporter fails the run on it. It changes
 * nothing else.
 * @param {RunnerTask} task
 * @param {Readonly<{ entries: ReadonlyArray<unknown>; root: string; today: string; write: (line: string) => void }>} context
 */
export const excuseQuarantinedFailure = (
  task,
  { entries, root: base, today, write },
) => {
  if (task.type !== "test" || task.result?.state !== "fail") return;
  const entry = excusingEntry({
    entries,
    file: relative(base, task.file.filepath).replaceAll("\\", "/"),
    test: testNames(task, task.file).join(" > "),
    today,
  });
  if (entry === undefined) return;
  const errors = (task.result.errors ?? []).map((error) =>
    (error.stack ?? error.message ?? "no error").split("\n"),
  );
  errors.forEach((lines) => {
    write(`${lines.slice(0, keptErrorLines).join("\n")}\n`);
  });
  write(`${excusedFailureLine(entry, errors[0]?.[0] ?? "no error")}\n`);
  task.result.state = "pass";
  task.result.note = "quarantined: failed, reported as a warning";
  delete task.result.errors;
};

/**
 * Vitest's test runner with the quarantine: each package's `vitest.runner.mjs`
 * passes it Vitest's own `TestRunner` (this module does not import Vitest,
 * which the repository root does not install). Each worker reads the
 * quarantine file once.
 * @template {new (...arguments_: any[]) => { onAfterRunTask(test: any): unknown }} Runner
 * @param {Runner} baseRunner
 * @returns {Runner}
 */
export const withQuarantine = (baseRunner) => {
  const context = {
    entries: readEntries(),
    root,
    today: currentDate(),
    /** @param {string} line */
    write: (line) => {
      process.stderr.write(line);
    },
  };
  return class QuarantineRunner extends baseRunner {
    /** @override @param {RunnerTask} test */
    onAfterRunTask(test) {
      const result = super.onAfterRunTask(test);
      excuseQuarantinedFailure(test, context);
      return result;
    }
  };
};
