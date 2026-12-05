import console from "node:console";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";

import { isDirectRun, repositoryRoot } from "../dev/environment.mjs";
import { entryField } from "../lib/test-quarantine.mjs";

import { baseVariable, runGit } from "./change-scope.mjs";
import { defaultBase } from "./check-changed.mjs";

/**
 * Known host failures (docs/contributing/development.mdx#git-hooks): tests
 * that fail on one kind of host and pass in CI. The pre-push hook's related
 * tests print a listed test that fails on its listed host and do not block on
 * it. The check: every entry names its test as `<file> > <name>` with the
 * file tracked, a host (a `process.platform` value), a reason and the
 * ROADMAP.md row that fixes it; and the list never grows, so an entry the
 * base's list lacks fails. A base without the file accepts every entry.
 */

export const KNOWN_FAILURES_FILE = "scripts/quality/known-test-failures.json";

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
    `row "${entry.row}" is not a row of ROADMAP.md; name the row that fixes the test`,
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

/** The IDs of the ROADMAP.md table rows. @param {string} text */
export const roadmapRows = (text) =>
  new Set(
    [...text.matchAll(/^\| ([A-Z][A-Z0-9]*(?:-[A-Z0-9]+)*) \|/gmu)]
      .map(([, id = ""]) => id)
      .filter((id) => id !== "ID"),
  );

/** The listed known failures. @param {string} root */
export const readKnownFailures = (root) =>
  parseKnownFailures(readFileSync(join(root, KNOWN_FAILURES_FILE), "utf8"));

if (isDirectRun(import.meta.url)) {
  const base = process.env[baseVariable] ?? defaultBase(repositoryRoot);
  const shown = runGit(repositoryRoot, [
    "show",
    `${base}:${KNOWN_FAILURES_FILE}`,
  ]);
  const baseReadable =
    runGit(repositoryRoot, ["cat-file", "-e", `${base}^{commit}`]).status === 0;
  if (!baseReadable)
    console.info(
      `Known test failures: the base ${base} is not in this clone, so the list is not compared with it.`,
    );
  const entries = readKnownFailures(repositoryRoot);
  const findings = checkKnownFailures({
    ...(shown.status === 0
      ? { baseEntries: parseKnownFailures(shown.stdout) }
      : {}),
    entries,
    exists: (path) => existsSync(join(repositoryRoot, path)),
    rows: roadmapRows(readFileSync(join(repositoryRoot, "ROADMAP.md"), "utf8")),
  });
  findings.forEach((finding) => {
    console.error(finding);
  });
  if (findings.length > 0) process.exitCode = 1;
  else
    console.info(
      `Known test failures: ${String(entries.length)} entries, none added since ${base}.`,
    );
}
