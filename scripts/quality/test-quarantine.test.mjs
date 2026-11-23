import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import { repositoryRoot } from "../dev/environment.mjs";

import { workspaceDirectories } from "./package-ownership.mjs";
import { checkTestQuarantine, MAXIMUM_DAYS } from "./test-quarantine.mjs";

const SELF = "scripts/quality/test-quarantine.json";
const HINT =
  "package, file, reason and owner are text, issue is a https://github.com/vllnt/maia/issues/<number> URL, quarantined and expires are real days as YYYY-MM-DD";

const UNGOVERNED =
  "no vitest.config.mjs governs the file, so nothing would skip it; a test that Vitest does not run cannot be quarantined, fix the test instead";

const entry = {
  expires: "2026-12-07",
  file: "services/node/src/flaky.test.ts",
  issue: "https://github.com/vllnt/maia/issues/412",
  owner: "lane-runtime",
  package: "@maiaos/node",
  quarantined: "2026-11-23",
  reason: "It waits on a socket the host closes under load.",
};

/** The files of the fake repository: the entry's test, one in a package without Vitest, and the Node configuration. */
const files = new Set([
  entry.file,
  "packages/sdk/src/a.test.ts",
  "services/node/vitest.config.mjs",
]);

/** @param {ReadonlyArray<unknown>} entries @param {string} [today] */
const check = (entries, today = "2026-11-24") =>
  checkTestQuarantine({
    entries,
    exists: (path) => files.has(path),
    today,
  });

const label = `entry 1 (${entry.file})`;

void test("an empty file and a well formed entry pass", () => {
  assert.deepEqual(check([]), []);
  assert.deepEqual(check([entry]), []);
});

void test("an entry passes through its expiry day and fails the day after, naming its owner and issue", () => {
  assert.deepEqual(check([entry], entry.expires), []);
  assert.deepEqual(check([entry], "2026-12-08"), [
    `${SELF}: [expired] ${label}: the quarantine ended on 2026-12-07 (owner lane-runtime, issue ${entry.issue}); fix the test and remove the entry, or delete the test`,
  ]);
});

void test("a quarantine may last the cap and no longer", () => {
  assert.equal(MAXIMUM_DAYS, 14);
  // The fixture entry starts on 2026-11-23 and expires 14 days later.
  assert.deepEqual(check([entry]), []);
  assert.deepEqual(check([{ ...entry, expires: "2026-12-08" }]), [
    `${SELF}: [date] ${label}: a quarantine lasts 1 to 14 days, not 15; fix the test instead`,
  ]);
});

/** @type {ReadonlyArray<readonly [string, unknown, string]>} */
const badEntries = [
  [
    "a blank owner",
    { ...entry, owner: "  " },
    `[field] ${label}: owner missing or malformed; ${HINT}`,
  ],
  [
    "a missing reason",
    { ...entry, reason: undefined },
    `[field] ${label}: reason missing or malformed; ${HINT}`,
  ],
  [
    "an issue in another repository",
    { ...entry, issue: "https://github.com/other/maia/issues/412" },
    `[field] ${label}: issue missing or malformed; ${HINT}`,
  ],
  [
    "an issue without a number",
    { ...entry, issue: "https://github.com/vllnt/maia/issues/" },
    `[field] ${label}: issue missing or malformed; ${HINT}`,
  ],
  [
    "a day that does not exist",
    { ...entry, quarantined: "2026-02-30" },
    `[field] ${label}: quarantined missing or malformed; ${HINT}`,
  ],
  [
    "a date in another form",
    { ...entry, expires: "7 December" },
    `[field] ${label}: expires missing or malformed; ${HINT}`,
  ],
  [
    "an expiry on the quarantine day",
    { ...entry, expires: "2026-12-01", quarantined: "2026-12-01" },
    `[date] ${label}: a quarantine lasts 1 to 14 days, not 0; fix the test instead`,
  ],
  [
    "an expiry before the quarantine day",
    { ...entry, expires: "2026-12-01", quarantined: "2026-12-10" },
    `[date] ${label}: a quarantine lasts 1 to 14 days, not -9; fix the test instead`,
  ],
  [
    "a file that does not exist",
    { ...entry, file: "services/node/src/gone.test.ts" },
    "[file] entry 1 (services/node/src/gone.test.ts): the file does not exist; remove the entry",
  ],
  [
    "a file that no Vitest configuration governs",
    { ...entry, file: "packages/sdk/src/a.test.ts", package: "@maiaos/sdk" },
    `[file] entry 1 (packages/sdk/src/a.test.ts): ${UNGOVERNED}`,
  ],
  [
    "a value that is not an entry",
    undefined,
    `[field] entry 1 (no file): expires, file, issue, owner, package, quarantined, reason missing or malformed; ${HINT}`,
  ],
];

badEntries.forEach(([title, bad, finding]) => {
  void test(`${title} fails`, () => {
    assert.deepEqual(check([bad]), [`${SELF}: ${finding}`]);
  });
});

void test("an absolute path ends the search for a configuration", () => {
  assert.deepEqual(
    checkTestQuarantine({
      entries: [{ ...entry, file: "/etc/a.test.ts" }],
      exists: (path) => path === "/etc/a.test.ts",
      today: "2026-11-24",
    }),
    [`${SELF}: [file] entry 1 (/etc/a.test.ts): ${UNGOVERNED}`],
  );
});

/** The workspace packages that run Vitest, by directory. */
const vitestDirectories = () =>
  workspaceDirectories(repositoryRoot).filter((directory) => {
    const manifest = /** @type {{ devDependencies?: { vitest?: string } }} */ (
      JSON.parse(
        readFileSync(join(repositoryRoot, directory, "package.json"), "utf8"),
      )
    );
    return manifest.devDependencies?.vitest !== undefined;
  });

void test("every package that runs Vitest excludes the quarantined files in its Vitest configuration", () => {
  const directories = vitestDirectories();
  assert.ok(directories.length >= 4, String(directories.length));
  directories.forEach((directory) => {
    const configurations = readdirSync(join(repositoryRoot, directory)).filter(
      (file) => file.startsWith("vitest.config."),
    );
    assert.deepEqual(
      configurations,
      ["vitest.config.mjs"],
      `${directory} must have one vitest.config.mjs that excludes quarantined(import.meta.dirname) from scripts/lib/test-quarantine.mjs, so a quarantined test does not run (docs/contributing/testing.mdx#flaky-tests)`,
    );
    const source = readFileSync(
      join(repositoryRoot, directory, "vitest.config.mjs"),
      "utf8",
    );
    assert.match(
      source,
      /scripts\/lib\/test-quarantine\.mjs[\s\S]*quarantined\(import\.meta\.dirname\)/u,
      `${directory}: vitest.config.mjs must exclude quarantined(import.meta.dirname) from scripts/lib/test-quarantine.mjs`,
    );
    assert.match(
      source,
      /configDefaults\.exclude/u,
      `${directory}: vitest.config.mjs must keep configDefaults.exclude`,
    );
  });
});
