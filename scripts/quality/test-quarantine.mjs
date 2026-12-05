import console from "node:console";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import process from "node:process";

import { isDirectRun, repositoryRoot } from "../dev/environment.mjs";
import { renderRoadmap } from "../lib/roadmap.mjs";
import {
  activeEntries,
  currentDate,
  entryField,
  readEntries,
} from "../lib/test-quarantine.mjs";

import { sliceStates } from "./roadmap-policy.mjs";

/**
 * Flaky test quarantine check (docs/contributing/testing.mdx#flaky-tests): each
 * entry of test-quarantine.json is well formed, names a test that a runner
 * with the quarantine runs, points at the roadmap row that fixes it and is
 * not past its expiry. A finding names the fix, and any finding exits 1.
 * `--active <file>` prints the test names a file's entries still excuse, one
 * per line, for a shell runner.
 *
 * @typedef {Readonly<{ exists: (path: string) => boolean; read: (path: string) => string; roadmapRows: ReadonlyMap<string, string>; today: string }>} Context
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
const SELF = "scripts/quality/test-quarantine.json";
const HINT =
  "package, file, test, reason and owner are text, fix is the ID of the roadmap row that fixes the test, quarantined and expires are real days as YYYY-MM-DD";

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
      `the quarantine of "${field("test")}" ended on ${field("expires")} (owner ${field("owner")}); fix it under ROADMAP row ${field("fix")} and remove the entry, or delete the test`,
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
    [
      field("fix") !== "" && !context.roadmapRows.has(field("fix")),
      "fix",
      `the roadmap has no row ${field("fix")}; add the row that fixes the test under roadmap/, or name it`,
    ],
    [
      context.roadmapRows.get(field("fix"))?.startsWith("On main") === true,
      "fix",
      `roadmap row ${field("fix")} is on main already; name the open row that fixes the test`,
    ],
    ...dateRules(field, context.today),
    ...fileRules(field("file"), field("test"), context),
  ];
};

/**
 * Pure: every finding, in the order of the entries.
 * @param {Readonly<{ entries: ReadonlyArray<unknown> } & Context>} input
 * @returns {ReadonlyArray<string>}
 */
export const checkTestQuarantine = ({ entries, ...context }) =>
  entries.flatMap((entry, index) => {
    const file = entryField(entry, "file");
    const label = `entry ${String(index + 1)} (${file === "" ? "no file" : file})`;
    return rulesFor(entry, context)
      .filter(([broken]) => broken)
      .map(([, rule, message]) => `${SELF}: [${rule}] ${label}: ${message}`);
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
    const findings = checkTestQuarantine({
      entries,
      exists: (path) => existsSync(join(repositoryRoot, path)),
      read: readRepositoryFile,
      roadmapRows: sliceStates(renderRoadmap(repositoryRoot).text),
      today: currentDate(),
    });
    findings.forEach((finding) => {
      console.error(finding);
    });
    if (findings.length > 0) process.exitCode = 1;
    else
      console.info(
        `Test quarantine: ${String(entries.length)} entries, none expired.`,
      );
  } else {
    console.error(
      "Usage: node scripts/quality/test-quarantine.mjs [--active <file>]",
    );
    process.exitCode = 1;
  }
}
