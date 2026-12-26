import console from "node:console";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import process from "node:process";

import { isDirectRun, repositoryRoot } from "../../dev/environment.mjs";
import {
  activeEntries,
  currentDate,
  entryField,
  escapeWorkflowData,
  readEntries,
} from "../../lib/testing/test-quarantine.mjs";

/**
 * Flaky test quarantine check (docs/contributing/testing.mdx#flaky-tests): each
 * entry of test-quarantine.json is well formed, names a test that a runner
 * with the quarantine runs, names the work item that fixes it and is
 * not past its expiry. A finding names the fix, and any finding exits 1.
 * `--active <file>` prints the test names a file's entries still excuse, one
 * per line, for a shell runner.
 *
 * @typedef {Readonly<{ exists: (path: string) => boolean; read: (path: string) => string; today: string }>} Context
 * @typedef {readonly [broken: boolean, rule: string, message: string]} Rule
 */

export const MAXIMUM_DAYS = 14;

/**
 * Runners outside Vitest that read the quarantine: each names a failure
 * `<build> <scenario>` and leaves an active entry's failure out of its count.
 */
export const SHELL_RUNNERS = new Set([
  "services/node/native/process-host/testing/run-linux-host-checks.sh",
]);

const MILLISECONDS_PER_DAY = 86_400_000;
const SELF = "scripts/quality/test-policy/test-quarantine.json";
const HINT =
  "package, file, test, reason and owner are text, fix is the ID of the work item that fixes the test, quarantined and expires are real days as YYYY-MM-DD";

/** The day number of a real `YYYY-MM-DD` date, or NaN. @param {string} date */
const dayNumber = (date) => {
  const time = Date.parse(`${date}T00:00:00Z`);
  return Number.isNaN(time) ||
    new Date(time).toISOString().slice(0, 10) !== date
    ? Number.NaN
    : time / MILLISECONDS_PER_DAY;
};

/** @param {string} value */
const isDay = (value) => !Number.isNaN(dayNumber(value));

/** Each field and what makes its value well formed. @type {Readonly<Record<string, (value: string) => boolean>>} */
const WELL_FORMED = {
  expires: isDay,
  file: Boolean,
  fix: Boolean,
  owner: Boolean,
  package: Boolean,
  quarantined: isDay,
  reason: Boolean,
  test: Boolean,
};

/**
 * Whether a vitest.config.mjs sits in the folder or above it. Every such
 * configuration names the quarantine runner, which a tooling test checks.
 * @param {string} folder @param {(path: string) => boolean} exists
 * @returns {boolean}
 */
const governed = (folder, exists) =>
  exists(`${folder}/vitest.config.mjs`) ||
  (dirname(folder) !== folder && governed(dirname(folder), exists));

/** The names of the fields that an entry lacks or malforms. @param {unknown} entry */
const malformed = (entry) =>
  Object.entries(WELL_FORMED)
    .filter(([name, wellFormed]) => !wellFormed(entryField(entry, name)))
    .map(([name]) => name);

/**
 * Whether the file still holds the test: each word of the test's own name
 * (its last ` > ` part) appears in it. A renamed or deleted test fails.
 * @param {string} test @param {string} source
 */
const holdsTest = (test, source) =>
  (test.split(" > ").at(-1) ?? "")
    .split(/\s+/u)
    .every((word) => source.includes(word));

/**
 * The rules on the file and the test of an entry: the file exists, a runner
 * with the quarantine runs it, and it still holds the test.
 * @param {string} file @param {string} test @param {Context} context
 * @returns {ReadonlyArray<Rule>}
 */
const fileRules = (file, test, { exists, read }) => {
  const there = file !== "" && exists(file);
  const runs =
    there && (SHELL_RUNNERS.has(file) || governed(dirname(file), exists));
  return [
    [
      file !== "" && !there,
      "file",
      "the file does not exist; remove the entry",
    ],
    [
      there && !runs,
      "file",
      "no runner with the quarantine runs the file (a Vitest package, or a shell runner named in SHELL_RUNNERS); fix the test instead",
    ],
    [
      runs && test !== "" && !holdsTest(test, read(file)),
      "test",
      `the file holds no test named "${test}"; remove the entry, or name the test as its runner reports it`,
    ],
  ];
};

/**
 * The rules on the dates of an entry: it lasts 1 to MAXIMUM_DAYS days and has
 * not expired.
 * @param {(name: string) => string} field @param {string} today
 * @returns {ReadonlyArray<Rule>}
 */
const dateRules = (field, today) => {
  const days = dayNumber(field("expires")) - dayNumber(field("quarantined"));
  return [
    [
      days < 1 || days > MAXIMUM_DAYS,
      "date",
      `a quarantine lasts 1 to ${String(MAXIMUM_DAYS)} days, not ${String(days)}; fix the test instead`,
    ],
    [
      isDay(field("expires")) && today > field("expires"),
      "expired",
      `the quarantine of "${field("test")}" ended on ${field("expires")} (owner ${field("owner")}); fix it under ${field("fix")} and remove the entry, or delete the test`,
    ],
  ];
};

/**
 * Every rule for an entry.
 * @param {unknown} entry @param {Context} context
 * @returns {ReadonlyArray<Rule>}
 */
const rulesFor = (entry, context) => {
  /** @param {string} name */
  const field = (name) => entryField(entry, name);
  const bad = malformed(entry);
  return [
    [
      bad.length > 0,
      "field",
      `${bad.join(", ")} missing or malformed; ${HINT}`,
    ],
    ...dateRules(field, context.today),
    ...fileRules(field("file"), field("test"), context),
  ];
};

/** How a finding or a warning names an entry. @param {unknown} entry @param {number} index */
const entryLabel = (entry, index) => {
  const file = entryField(entry, "file");
  return `entry ${String(index + 1)} (${file === "" ? "no file" : file})`;
};

/**
 * Pure: every finding, in the order of the entries.
 * @param {Readonly<{ entries: ReadonlyArray<unknown> } & Context>} input
 * @returns {ReadonlyArray<string>}
 */
export const checkTestQuarantine = ({ entries, ...context }) =>
  entries.flatMap((entry, index) => {
    const label = entryLabel(entry, index);
    return rulesFor(entry, context)
      .filter(([broken]) => broken)
      .map(([, rule, message]) => `${SELF}: [${rule}] ${label}: ${message}`);
  });

/** The warning windows before checks fail on an entry, widest first. */
export const EXPIRY_WARNING_DAYS = [7, 3, 1];

/**
 * Pure: a warning for each entry whose quarantine ends within the widest
 * window, naming the narrowest window that holds it. Checks fail the day
 * after `expires`, so that day counts as one day before they fail.
 * @param {Readonly<{ entries: ReadonlyArray<unknown>; today: string }>} input
 * @returns {ReadonlyArray<string>}
 */
export const expiryWarnings = ({ entries, today }) =>
  entries.flatMap((entry, index) => {
    /** @param {string} name */
    const field = (name) => entryField(entry, name);
    const left = dayNumber(field("expires")) - dayNumber(today) + 1;
    const window = EXPIRY_WARNING_DAYS.findLast((days) => left <= days);
    if (left < 1 || window === undefined) return [];
    const label = entryLabel(entry, index);
    const days = left === 1 ? "1 day" : `${String(left)} days`;
    return [
      `${SELF}: [expiring] ${label}: the quarantine of "${field("test")}" ends on ${field("expires")}, so checks fail in ${days} (${String(window)}-day warning); fix it under ${field("fix")} (owner ${field("owner")}) and remove the entry`,
    ];
  });

/** @param {string} path */
const readRepositoryFile = (path) =>
  readFileSync(join(repositoryRoot, path), "utf8");

if (isDirectRun(import.meta.url)) {
  const entries = readEntries();
  const [option, file, ...rest] = process.argv.slice(2);
  if (option === "--active" && file !== undefined && rest.length === 0) {
    activeEntries({ entries, file, today: currentDate() }).forEach((entry) => {
      console.info(entryField(entry, "test"));
    });
  } else if (option === undefined) {
    const today = currentDate();
    const findings = checkTestQuarantine({
      entries,
      exists: (path) => existsSync(join(repositoryRoot, path)),
      read: readRepositoryFile,
      today,
    });
    findings.forEach((finding) => {
      console.error(finding);
    });
    const annotate = process.env.GITHUB_ACTIONS === "true";
    expiryWarnings({ entries, today }).forEach((warning) => {
      console.warn(
        annotate
          ? `::warning title=Test quarantine ends soon::${escapeWorkflowData(warning)}`
          : warning,
      );
    });
    if (findings.length > 0) process.exitCode = 1;
    else
      console.info(
        `Test quarantine: ${String(entries.length)} entries, none expired.`,
      );
  } else {
    console.error(
      "Usage: node scripts/quality/test-policy/test-quarantine.mjs [--active <file>]",
    );
    process.exitCode = 1;
  }
}
