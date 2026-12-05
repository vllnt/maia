import console from "node:console";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";

import { isDirectRun, repositoryRoot } from "../dev/environment.mjs";
import { renderRoadmap } from "../lib/roadmap.mjs";
import { entryField } from "../lib/test-quarantine.mjs";

import { runGit } from "./change-scope.mjs";
import { defaultBase } from "./check-changed.mjs";

/**
 * Known host failures (docs/contributing/development.mdx#git-hooks): tests
 * that fail on one kind of host and pass in CI. The pre-push hook's related
 * tests print a listed test that fails on its listed host and do not block on
 * it. The check: every entry names its test as `<file> > <name>` with the
 * file tracked, a host (a `process.platform` value), a reason and the
 * roadmap row that fixes it; and the list never grows, so an entry the
 * base's list lacks fails. A base without the file accepts every entry.
 */

export const KNOWN_FAILURES_FILE = "scripts/quality/known-test-failures.json";

/** The variable CI names the comparison base in. */
const baseVariable = "KNOWN_FAILURES_BASE";

const hosts = new Set([
  "aix",
  "darwin",
  "freebsd",
  "linux",
  "openbsd",
  "sunos",
  "win32",
]);

/** @typedef {Readonly<{ host: string; reason: string; row: string; test: string }>} KnownFailure */

/** The entries of a known-failures file's text. @param {string} text @returns {ReadonlyArray<KnownFailure>} */
export const parseKnownFailures = (text) => {
  const { entries } = /** @type {{ entries?: unknown }} */ (JSON.parse(text));
  if (!Array.isArray(entries))
    throw new TypeError(`${KNOWN_FAILURES_FILE} must hold an "entries" list`);
  return entries.map((entry) => ({
    host: entryField(entry, "host"),
    reason: entryField(entry, "reason"),
    row: entryField(entry, "row"),
    test: entryField(entry, "test"),
  }));
};

/** @param {KnownFailure} entry */
const keyOf = ({ host, test }) => `${host} ${test}`;

/**
 * The inputs of the check. `baseEntries` is the base's list, when the base
 * has the file.
 * @typedef {Readonly<{ baseEntries?: ReadonlyArray<KnownFailure>; entries: ReadonlyArray<KnownFailure>; exists: (path: string) => boolean; rows: ReadonlySet<string> }>} KnownFailuresInput
 */

/**
 * Each rule of an entry: whether it breaks the rule, and the message.
 * @param {KnownFailure} entry @param {KnownFailuresInput} input @param {ReadonlySet<string> | undefined} before
 * @returns {ReadonlyArray<readonly [boolean, string]>}
 */
const rulesFor = (entry, { exists, rows }, before) => [
  [
    !entry.test.includes(" > ") || !exists(entry.test.split(" > ")[0] ?? ""),
    `test must be "<tracked file> > <test name>", not "${entry.test}"`,
  ],
  [
    !hosts.has(entry.host),
    `host must be a process.platform value, not "${entry.host}"`,
  ],
  [entry.reason === "", "reason is missing"],
  [
    !rows.has(entry.row),
    `row "${entry.row}" is not a row of the roadmap; name the row that fixes the test`,
  ],
  [
    before !== undefined && !before.has(keyOf(entry)),
    "the base does not list it, and the list only shrinks: fix the test instead",
  ],
];

/**
 * Pure: every finding, in the order of the entries.
 * @param {KnownFailuresInput} input
 * @returns {ReadonlyArray<string>}
 */
export const checkKnownFailures = (input) => {
  const before =
    input.baseEntries === undefined
      ? undefined
      : new Set(input.baseEntries.map((entry) => keyOf(entry)));
  return input.entries.flatMap((entry, index) =>
    rulesFor(entry, input, before)
      .filter(([broken]) => broken)
      .map(
        ([, message]) =>
          `${KNOWN_FAILURES_FILE}: entry ${String(index + 1)}: ${message}`,
      ),
  );
};

/** The IDs of the roadmap's table rows. @param {string} text the whole roadmap */
export const roadmapRows = (text) =>
  new Set(
    [...text.matchAll(/^\| ([A-Z][A-Z0-9]*(?:-[A-Z0-9]+)*) \|/gmu)]
      .map(([, id = ""]) => id)
      .filter((id) => id !== "ID"),
  );

/** The listed known failures. @param {string} root */
export const readKnownFailures = (root) =>
  parseKnownFailures(readFileSync(join(root, KNOWN_FAILURES_FILE), "utf8"));

/**
 * The base to compare the list with. CI names it in KNOWN_FAILURES_BASE (the
 * pull request's base, the merge group's, or the commit before the push),
 * and a missing CI base fails: CI is where the rule holds. A local run
 * compares with the default base and notes a missing one; it ignores
 * the variable, which CI alone sets.
 * @param {Readonly<NodeJS.ProcessEnv>} environment
 * @returns {Readonly<{ base: string; required: boolean }>}
 */
export const comparisonBase = (environment) => {
  const named =
    environment.GITHUB_ACTIONS === "true"
      ? environment[baseVariable]
      : undefined;
  return named === undefined || named === ""
    ? {
        base: defaultBase(repositoryRoot),
        required: environment.GITHUB_ACTIONS === "true",
      }
    : { base: named, required: true };
};

/** The base's list, or undefined when the base lacks the file. @param {string} base */
const baseEntriesAt = (base) => {
  const shown = runGit(repositoryRoot, [
    "show",
    `${base}:${KNOWN_FAILURES_FILE}`,
  ]);
  return shown.status === 0 ? parseKnownFailures(shown.stdout) : undefined;
};

/** Checks the list against `base` and prints the findings; returns the exit code. @param {string} base @param {boolean} readable */
const checkAgainst = (base, readable) => {
  const baseEntries = readable ? baseEntriesAt(base) : undefined;
  const entries = readKnownFailures(repositoryRoot);
  const findings = checkKnownFailures({
    ...(baseEntries === undefined ? {} : { baseEntries }),
    entries,
    exists: (path) => existsSync(join(repositoryRoot, path)),
    rows: roadmapRows(renderRoadmap(repositoryRoot).text),
  });
  findings.forEach((finding) => {
    console.error(finding);
  });
  if (findings.length > 0) return 1;
  console.info(
    `Known test failures: ${String(entries.length)} entries, none added since ${base}.`,
  );
  return 0;
};

if (isDirectRun(import.meta.url)) {
  const { base, required } = comparisonBase(process.env);
  const readable =
    runGit(repositoryRoot, ["cat-file", "-e", `${base}^{commit}`]).status === 0;
  const note = `Known test failures: the base ${base} is not in this clone, so the list cannot be compared with it.`;
  if (readable || !required) {
    if (!readable) console.info(note);
    process.exitCode = checkAgainst(base, readable);
  } else {
    console.error(`${note} CI names the base in ${baseVariable}; fetch it.`);
    process.exitCode = 1;
  }
}
