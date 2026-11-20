import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { fileURLToPath, URL } from "node:url";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  describeFindings,
  NEUTRAL_HOSTNAME,
  PROMPT_MARKER,
  scanFixtures,
  scanFixtureText,
} from "./harness-fixture-scan.mjs";

const script = fileURLToPath(
  new URL("harness-fixture-scan.mjs", import.meta.url),
);

// Built at run time, so this file itself holds no token-shaped text.
const token = `ghp_${"a1B2".repeat(9)}`;
const vendorKey = `sk-${"x9".repeat(20)}`;

const clean = JSON.stringify({
  dir: "vendor",
  line: { cwd: "<work>/src", host: NEUTRAL_HOSTNAME, user: "<home>" },
});

/** One planted value per case, with the kind the scan must report. */
const planted = [
  ["home", '{"cwd":"/home/someone/project"}'],
  ["home", '{"cwd":"/Users/someone/project"}'],
  ["path", '{"file":"/tmp/run-1/out.txt"}'],
  ["hostname", '{"host":"build-box.local"}'],
  ["hostname", '{"host":"10.20.30.40"}'],
  ["email", '{"author":"person@corp.test"}'],
  ["token", `{"note":"${token}"}`],
  ["token", `{"note":"${vendorKey}"}`],
  ["token", '{"header":"Bearer abcdefghijklmnopqrstuvwx"}'],
  ["token", '{"apiKey":"abcdefghijklmnopqrstuvwx"}'],
  ["prompt", `{"text":"${PROMPT_MARKER}first Summarize the build log."}`],
];

const runScan = (/** @type {string} */ root) =>
  spawnSync(process.execPath, [script, root], { encoding: "utf8" });

let directory = "";

beforeAll(() => {
  directory = mkdtempSync(join(tmpdir(), "maia-fixture-scan-"));
});

afterAll(() => {
  rmSync(directory, { force: true, recursive: true });
});

describe("harness fixture scan findings", () => {
  it("accepts a redacted line", () => {
    expect(scanFixtureText("clean.jsonl", clean)).toEqual([]);
  });

  it.each(planted)(
    "reports a planted %s on its line and never prints it",
    (kind, text) => {
      const findings = scanFixtureText("f.jsonl", `${clean}\n${text}`);
      expect(findings).toContainEqual({ file: "f.jsonl", kind, line: 2 });
      expect(findings.every(({ line }) => line === 2)).toBe(true);
      const report = describeFindings(findings, "");
      expect(report).toContain(`f.jsonl:2: unredacted ${kind}`);
      expect(report).not.toContain(text.slice(10, 30));
    },
  );
});

describe("harness fixture scan names", () => {
  it("matches a host's short name as a whole word, never inside another word", () => {
    const names = ["ops"];
    expect(
      scanFixtureText("f.jsonl", '{"note":"stops options"}', names),
    ).toEqual([]);
    expect(scanFixtureText("f.jsonl", '{"user":"ops"}', names)).toEqual([
      { file: "f.jsonl", kind: "name", line: 1 },
    ]);
  });
});

describe("harness fixture scan files", () => {
  it("reports a recording host's own name and user name", () => {
    const names = [`${hostname()}-private`, "someone-else"];
    expect(
      scanFixtureText("f.jsonl", `{"host":"${names[0] ?? ""}"}`, names),
    ).toEqual([{ file: "f.jsonl", kind: "name", line: 1 }]);
  });

  it("fails on an empty directory, because a scan of nothing proves nothing", () => {
    const empty = join(directory, "empty");
    mkdirSync(empty);
    expect(scanFixtures(empty)).toEqual([
      { file: empty, kind: "no-fixtures", line: 0 },
    ]);
  });

  it("exits 1 naming the file and line of a planted token, and 0 once it is removed", () => {
    const root = join(directory, "cli");
    mkdirSync(root);
    const file = join(root, "case.jsonl");
    writeFileSync(file, `${clean}\n{"note":"${token}"}\n`);
    const failed = runScan(root);
    expect(failed.status).toBe(1);
    expect(failed.stderr).toBe("case.jsonl:2: unredacted token\n");
    writeFileSync(file, `${clean}\n`);
    const passed = runScan(root);
    expect(passed.status).toBe(0);
  });
});
