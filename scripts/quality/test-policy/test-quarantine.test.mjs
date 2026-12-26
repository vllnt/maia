import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import { repositoryRoot } from "../../dev/environment.mjs";
import { packageDirectories } from "../import-graph/package-ownership.mjs";

import {
  checkTestQuarantine,
  EXPIRY_WARNING_DAYS,
  expiryWarnings,
  MAXIMUM_DAYS,
  SHELL_RUNNERS,
} from "./test-quarantine.mjs";

const SELF = "scripts/quality/test-policy/test-quarantine.json";
const HINT =
  "package, file, test, reason and owner are text, fix is the ID of the work item that fixes the test, quarantined and expires are real days as YYYY-MM-DD";

const UNRUN =
  "no runner with the quarantine runs the file (a Vitest package, or a shell runner named in SHELL_RUNNERS); fix the test instead";

const shellRunner = [...SHELL_RUNNERS][0] ?? "";

const entry = {
  expires: "2026-12-07",
  file: "services/node/src/flaky.test.ts",
  fix: "FLAKE-SOCKET",
  owner: "lane-runtime",
  package: "@maiaos/node",
  quarantined: "2026-11-23",
  reason: "It waits on a socket the host closes under load.",
  test: "socket > waits on the host socket",
};

/** The files of the fake repository and their text. */
const files = new Map([
  ["packages/sdk/src/a.test.ts", 'it("a", ...'],
  ["services/node/vitest.config.mjs", ""],
  [entry.file, 'describe("socket", () => { it("waits on the host socket", ...'],
  [
    shellRunner,
    "scenarios=(vendor-limits)\nfor helper in maia-process-host-sanitized",
  ],
]);

/** @param {ReadonlyArray<unknown>} entries @param {string} [today] */
const check = (entries, today = "2026-11-24") =>
  checkTestQuarantine({
    entries,
    exists: (path) => files.has(path),
    read: (path) => files.get(path) ?? "",
    today,
  });

const label = `entry 1 (${entry.file})`;

void test("an empty file and a well formed entry pass", () => {
  assert.deepEqual(check([]), []);
  assert.deepEqual(check([entry]), []);
});

void test("an entry passes through its expiry day and fails the day after, naming the test, its owner and the fix row", () => {
  assert.deepEqual(check([entry], entry.expires), []);
  assert.deepEqual(check([entry], "2026-12-08"), [
    `${SELF}: [expired] ${label}: the quarantine of "socket > waits on the host socket" ended on 2026-12-07 (owner lane-runtime); fix it under FLAKE-SOCKET and remove the entry, or delete the test`,
  ]);
});

/** The expiry warning of the fixture entry. @param {string} days @param {number} window */
const warning = (days, window) =>
  `${SELF}: [expiring] ${label}: the quarantine of "socket > waits on the host socket" ends on 2026-12-07, so checks fail in ${days} (${String(window)}-day warning); fix it under FLAKE-SOCKET (owner lane-runtime) and remove the entry`;

void test("an entry warns 7, 3 and 1 days before checks fail on it, and not before or after", () => {
  assert.deepEqual(EXPIRY_WARNING_DAYS, [7, 3, 1]);
  /** @param {string} today */
  const warn = (today) => expiryWarnings({ entries: [entry], today });
  // Checks fail on 2026-12-08, the day after the entry expires.
  assert.deepEqual(warn("2026-11-30"), []);
  assert.deepEqual(warn("2026-12-01"), [warning("7 days", 7)]);
  assert.deepEqual(warn("2026-12-04"), [warning("4 days", 7)]);
  assert.deepEqual(warn("2026-12-05"), [warning("3 days", 3)]);
  assert.deepEqual(warn("2026-12-06"), [warning("2 days", 3)]);
  assert.deepEqual(warn("2026-12-07"), [warning("1 day", 1)]);
  assert.deepEqual(warn("2026-12-08"), []);
  assert.deepEqual(
    expiryWarnings({
      entries: [{ ...entry, expires: "not a day" }],
      today: "2026-12-07",
    }),
    [],
  );
  const [nameless] = expiryWarnings({
    entries: [{ ...entry, file: "" }],
    today: "2026-12-07",
  });
  assert.match(nameless ?? "", /\[expiring\] entry 1 \(no file\): /u);
});

void test("a quarantine may last the cap and no longer", () => {
  assert.equal(MAXIMUM_DAYS, 14);
  // The fixture entry starts on 2026-11-23 and expires 14 days later.
  assert.deepEqual(check([entry]), []);
  assert.deepEqual(check([{ ...entry, expires: "2026-12-08" }]), [
    `${SELF}: [date] ${label}: a quarantine lasts 1 to 14 days, not 15; fix the test instead`,
  ]);
});

void test("a scenario of a shell runner with the quarantine passes", () => {
  assert.deepEqual(
    check([
      {
        ...entry,
        file: shellRunner,
        test: "maia-process-host-sanitized vendor-limits",
      },
    ]),
    [],
  );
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
    "a missing test name",
    { ...entry, test: "" },
    `[field] ${label}: test missing or malformed; ${HINT}`,
  ],
  [
    "a missing fix row",
    { ...entry, fix: undefined },
    `[field] ${label}: fix missing or malformed; ${HINT}`,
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
    "a file that no runner with the quarantine runs",
    { ...entry, file: "packages/sdk/src/a.test.ts", package: "@maiaos/sdk" },
    `[file] entry 1 (packages/sdk/src/a.test.ts): ${UNRUN}`,
  ],
  [
    "a test the file no longer holds",
    { ...entry, test: "socket > waits on the renamed socket" },
    `[test] ${label}: the file holds no test named "socket > waits on the renamed socket"; remove the entry, or name the test as its runner reports it`,
  ],
  [
    "a value that is not an entry",
    undefined,
    `[field] entry 1 (no file): expires, file, fix, owner, package, quarantined, reason, test missing or malformed; ${HINT}`,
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
      read: () => "",
      today: "2026-11-24",
    }),
    [`${SELF}: [file] entry 1 (/etc/a.test.ts): ${UNRUN}`],
  );
});

/** The workspace packages that run Vitest, by directory. */
const vitestDirectories = () =>
  packageDirectories(repositoryRoot).filter((directory) => {
    const manifest = /** @type {{ devDependencies?: { vitest?: string } }} */ (
      JSON.parse(
        readFileSync(join(repositoryRoot, directory, "package.json"), "utf8"),
      )
    );
    return manifest.devDependencies?.vitest !== undefined;
  });

/** @param {string} path */
const read = (path) => readFileSync(join(repositoryRoot, path), "utf8");

void test("every package that runs Vitest runs its tests with the quarantine runner", () => {
  const directories = vitestDirectories();
  assert.ok(directories.length >= 4, String(directories.length));
  directories.forEach((directory) => {
    const configurations = readdirSync(join(repositoryRoot, directory)).filter(
      (file) => file.startsWith("vitest.config."),
    );
    assert.deepEqual(
      configurations,
      ["vitest.config.mjs"],
      `${directory} must have one vitest.config.mjs that names runner: "./vitest.runner.mjs" (docs/contributing/testing.mdx#flaky-tests)`,
    );
    assert.match(
      read(`${directory}/vitest.config.mjs`),
      /runner: "\.\/vitest\.runner\.mjs"/u,
      `${directory}: vitest.config.mjs must name runner: "./vitest.runner.mjs"`,
    );
    assert.match(
      read(`${directory}/vitest.runner.mjs`),
      /import \{ TestRunner \} from "vitest";[\s\S]*scripts\/lib\/testing\/test-quarantine\.mjs[\s\S]*export default withQuarantine\(TestRunner\);/u,
      `${directory}: vitest.runner.mjs must export withQuarantine(TestRunner)`,
    );
  });
});

void test("each shell runner with the quarantine reads its own active entries and counts the rest", () => {
  SHELL_RUNNERS.forEach((file) => {
    const source = read(file);
    assert.ok(
      source.includes(
        `scripts/quality/test-policy/test-quarantine.mjs" --active \\\n  ${file}`,
      ),
      `${file} must read node scripts/quality/test-policy/test-quarantine.mjs --active ${file}`,
    );
    assert.match(
      source,
      /grep -Fxq -- "\$helper \$scenario" <<< "\$quarantined"/u,
    );
  });
});
