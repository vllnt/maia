import console from "node:console";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import process from "node:process";

import { isDirectRun, repositoryRoot } from "../dev/environment.mjs";
import {
  currentDate,
  entryField,
  readEntries,
} from "../lib/test-quarantine.mjs";

/**
 * Flaky test quarantine check (docs/contributing/testing.mdx#flaky-tests): each
 * entry of test-quarantine.json is well formed, runs under Vitest and is not
 * past its expiry. A finding names the fix, and any finding exits 1.
 *
 * @typedef {Readonly<{ exists: (path: string) => boolean; today: string }>} Context
 * @typedef {readonly [broken: boolean, rule: string, message: string]} Rule
 */

export const MAXIMUM_DAYS = 14;

const MILLISECONDS_PER_DAY = 86_400_000;
const SELF = "scripts/quality/test-quarantine.json";
const HINT =
  "package, file, reason and owner are text, issue is a https://github.com/vllnt/maia/issues/<number> URL, quarantined and expires are real days as YYYY-MM-DD";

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
  issue: (value) =>
    /^https:\/\/github\.com\/vllnt\/maia\/issues\/[1-9]\d*$/u.test(value),
  owner: Boolean,
  package: Boolean,
  quarantined: isDay,
  reason: Boolean,
};

/**
 * Whether a vitest.config.mjs sits in the folder or above it. A Vitest
 * configuration is what excludes a quarantined test.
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
 * The rules on the file of an entry: it exists, and Vitest runs it.
 * @param {string} file @param {(path: string) => boolean} exists
 * @returns {ReadonlyArray<Rule>}
 */
const fileRules = (file, exists) => {
  const there = file !== "" && exists(file);
  return [
    [
      file !== "" && !there,
      "file",
      "the file does not exist; remove the entry",
    ],
    [
      there && !governed(dirname(file), exists),
      "file",
      "no vitest.config.mjs governs the file, so nothing would skip it; a test that Vitest does not run cannot be quarantined, fix the test instead",
    ],
  ];
};

/**
 * Every rule for an entry.
 * @param {unknown} entry @param {Context} context
 * @returns {ReadonlyArray<Rule>}
 */
const rulesFor = (entry, { exists, today }) => {
  /** @param {string} name */
  const field = (name) => entryField(entry, name);
  const bad = malformed(entry);
  const days = dayNumber(field("expires")) - dayNumber(field("quarantined"));
  return [
    [
      bad.length > 0,
      "field",
      `${bad.join(", ")} missing or malformed; ${HINT}`,
    ],
    [
      days < 1 || days > MAXIMUM_DAYS,
      "date",
      `a quarantine lasts 1 to ${String(MAXIMUM_DAYS)} days, not ${String(days)}; fix the test instead`,
    ],
    [
      isDay(field("expires")) && today > field("expires"),
      "expired",
      `the quarantine ended on ${field("expires")} (owner ${field("owner")}, issue ${field("issue")}); fix the test and remove the entry, or delete the test`,
    ],
    ...fileRules(field("file"), exists),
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

if (isDirectRun(import.meta.url)) {
  const entries = readEntries();
  const findings = checkTestQuarantine({
    entries,
    exists: (path) => existsSync(join(repositoryRoot, path)),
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
}
