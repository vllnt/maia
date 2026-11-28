import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import test from "node:test";
import { fileURLToPath, URL } from "node:url";

import {
  checkStagedSecrets,
  readFindings,
  secretScannerVersion,
} from "./secret-scan.mjs";

/** @param {import("node:test").TestContext} context */
const temporaryDirectory = (context) => {
  const directory = mkdtempSync(join(tmpdir(), "maia-secret-scan-"));
  context.after(() => {
    rmSync(directory, { force: true, recursive: true });
  });
  return directory;
};

/**
 * A stand-in scanner: it answers `version`, and for a scan it records its
 * arguments and directory, prints `report` and exits with `status`. The
 * tooling tests run where the real scanner is not installed.
 * @param {import("node:test").TestContext} context
 * @param {Readonly<{ report: string; status: number; version?: string }>} answer
 */
const standInScanner = (
  context,
  { report, status, version = secretScannerVersion },
) => {
  const directory = temporaryDirectory(context);
  writeFileSync(join(directory, "report.json"), report);
  const command = join(directory, "scanner");
  writeFileSync(
    command,
    [
      "#!/bin/sh",
      `if [ "$1" = version ]; then echo '${version}'; exit 0; fi`,
      `printf '%s\\n' "$*" > '${directory}/arguments'`,
      `pwd -P > '${directory}/directory'`,
      `cat '${directory}/report.json'`,
      `exit ${String(status)}`,
      "",
    ].join("\n"),
    { mode: 0o755 },
  );
  return {
    command,
    /** @param {string} name */
    recorded: (name) => readFileSync(join(directory, name), "utf8").trim(),
    root: directory,
  };
};

/** @param {string} file @param {number} line @param {string} rule */
const finding = (file, line, rule) => ({
  ["File"]: file,
  ["Match"]: "REDACTED",
  ["RuleID"]: rule,
  ["Secret"]: "REDACTED",
  ["StartLine"]: line,
});

void test("a finding fails the scan with its file, line and rule", (context) => {
  const scanner = standInScanner(context, {
    report: JSON.stringify([
      finding("config.env", 3, "generic-api-key"),
      finding("src/keys.ts", 12, "private-key"),
    ]),
    status: 1,
  });
  const outcome = checkStagedSecrets(scanner);
  assert.deepEqual(outcome.problems, [
    "config.env:3 adds what the secret scanner reads as a secret (rule generic-api-key)",
    "src/keys.ts:12 adds what the secret scanner reads as a secret (rule private-key)",
  ]);
  assert.match(outcome.fix ?? "", /git restore --staged/u);
  assert.match(outcome.fix ?? "", /\.gitleaks\.toml/u);
  assert.equal(outcome.notes, undefined);
});

void test("scans the staged changes of the repository, redacted", (context) => {
  const scanner = standInScanner(context, { report: "[]", status: 0 });
  checkStagedSecrets(scanner);
  assert.equal(
    scanner.recorded("arguments"),
    "git --pre-commit --staged --redact --config .gitleaks.toml --no-banner --no-color --log-level error --report-format json --report-path -",
  );
  assert.equal(scanner.recorded("directory"), realpathSync(scanner.root));
});

void test("another version of the scanner leaves one note and runs no scan", (context) => {
  const scanner = standInScanner(context, {
    report: JSON.stringify([finding("a.txt", 1, "rule")]),
    status: 1,
    version: "8.99.0",
  });
  const outcome = checkStagedSecrets(scanner);
  assert.deepEqual(outcome.problems, []);
  assert.equal(outcome.fix, undefined);
  assert.equal(outcome.notes?.length, 1);
  const [note = ""] = outcome.notes ?? [];
  assert.ok(
    note.includes(`found gitleaks 8.99.0, want ${secretScannerVersion}`),
    note,
  );
  assert.ok(note.includes("CI runs the scan"), note);
  assert.throws(() => scanner.recorded("arguments"), /ENOENT/u);
});

void test("a clean scan passes with nothing to say", (context) => {
  const scanner = standInScanner(context, { report: "[]", status: 0 });
  assert.deepEqual(checkStagedSecrets(scanner), { problems: [] });
});

void test("a missing scanner leaves one note that says how to get it, and passes", () => {
  const outcome = checkStagedSecrets({
    command: join(tmpdir(), "maia-no-such-secret-scanner"),
    root: tmpdir(),
  });
  assert.deepEqual(outcome.problems, []);
  assert.equal(outcome.fix, undefined);
  assert.equal(outcome.notes?.length, 1);
  const [note = ""] = outcome.notes ?? [];
  assert.ok(note.includes(`gitleaks ${secretScannerVersion}`), note);
  assert.ok(note.includes("docs/contributing/development.mdx"), note);
  assert.ok(note.includes("CI runs the scan"), note);
  assert.ok(!note.includes("\n"), note);
});

void test("a scanner that fails without a report fails the scan", (context) => {
  const scanner = standInScanner(context, { report: "", status: 1 });
  const { problems } = checkStagedSecrets(scanner);
  assert.equal(problems.length, 1);
  assert.match(problems[0] ?? "", /failed \(exit 1\)/u);
});

void test("never repeats a value the report carries", (context) => {
  const value = ["not", "redacted", "value"].join("-");
  const scanner = standInScanner(context, {
    report: JSON.stringify([
      { ...finding("a.txt", 1, "rule"), ["Match"]: value, ["Secret"]: value },
    ]),
    status: 1,
  });
  const outcome = checkStagedSecrets(scanner);
  assert.equal(outcome.problems.length, 1);
  assert.ok(!JSON.stringify(outcome).includes(value));
});

const reader = fileURLToPath(new URL("secret-scan.mjs", import.meta.url));

/**
 * The reader as the workflow runs it, on a report file and the scanner's
 * exit status.
 * @param {import("node:test").TestContext} context
 * @param {string} report @param {number} status
 */
const readInCi = (context, report, status) => {
  const file = join(temporaryDirectory(context), "report.json");
  writeFileSync(file, report);
  const run = spawnSync(
    process.execPath,
    [reader, "--report", file, "--status", String(status)],
    { encoding: "utf8" },
  );
  return { output: `${run.stdout}${run.stderr}`, status: run.status };
};

void test("the CI reader names a file, a line, a rule and a short commit, never the match text or the value", (context) => {
  const value = ["not", "redacted", "value"].join("-");
  const rest = ["rest", "of", "the", "line"].join("-");
  const { output, status } = readInCi(
    context,
    JSON.stringify([
      {
        ...finding("deploy/run.sh", 7, "curl-auth-user"),
        ["Author"]: "Some Person",
        ["Commit"]: "0123456789abcdef0123456789abcdef01234567",
        ["Email"]: "person@example.invalid",
        ["Match"]: `${rest} REDACTED ${rest}`,
        ["Secret"]: value,
      },
    ]),
    1,
  );
  assert.equal(status, 1);
  assert.match(
    output,
    /^deploy\/run\.sh:7 adds what the secret scanner reads as a secret \(rule curl-auth-user, commit 01234567\)$/mu,
  );
  [value, rest, "Some Person", "person@example.invalid", "89abcdef"].forEach(
    (text) => {
      assert.ok(!output.includes(text), `the output holds ${text}`);
    },
  );
});

void test("the CI reader passes a clean scan and fails a scanner that failed without a report", (context) => {
  assert.deepEqual(readInCi(context, "[]", 0), { output: "", status: 0 });
  const failed = readInCi(context, "", 1);
  assert.equal(failed.status, 1);
  assert.match(failed.output, /failed \(exit 1\)/u);
});

void test("the CI reader fails a scan that left no report, whatever its status", () => {
  const run = spawnSync(
    process.execPath,
    [
      reader,
      "--report",
      join(tmpdir(), "maia-no-such-secret-report.json"),
      "--status",
      "0",
    ],
    { encoding: "utf8" },
  );
  assert.equal(run.status, 1);
  assert.match(run.stderr, /left no report/u);
});

void test("reads no finding from text that holds no report", () => {
  assert.deepEqual(readFindings("[]"), []);
  assert.deepEqual(readFindings("not json"), []);
  assert.deepEqual(readFindings('{"File":"a"}'), []);
});
