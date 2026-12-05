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
  VENDOR_CATALOG_KEYS,
} from "./harness-fixture-scan.mjs";

const script = fileURLToPath(
  new URL("harness-fixture-scan.mjs", import.meta.url),
);

// Built at run time, so this file itself holds no token-shaped text.
const token = `ghp_${"a1B2".repeat(9)}`;
const vendorKey = `sk-${"x9".repeat(20)}`;

const clean = JSON.stringify({
  dir: "vendor",
  line: {
    cli: "1.2.3",
    cwd: "<work>/src",
    host: NEUTRAL_HOSTNAME,
    session: "<uuid-1>",
    user: "<home>",
    userAgent: "client/1.2.3 <system> unknown (client; 0.0.0)",
  },
});

/** One planted value per case, with the kind the scan must report. */
const planted = [
  ["home", '{"cwd":"/home/someone/project"}'],
  ["home", '{"cwd":"/Users/someone/project"}'],
  ["home", '{"url":"file:///home/someone/project"}'],
  ["path", '{"cwd":"/var/home/someone/project"}'],
  ["path", '{"file":"/tmp/run-1/out.txt"}'],
  ["hostname", '{"host":"build-box.local"}'],
  ["hostname", '{"host":"10.20.30.40"}'],
  ["system", '{"userAgent":"client/1.2.3 (Ubuntu 26.4.0; x86_64) unknown"}'],
  ["system", '{"userAgent":"client/1.2.3 (Mac OS 15.1; arm64) unknown"}'],
  ["system", '{"os":"Linux 7.0.0-43-generic"}'],
  ["system", '{"os":"Darwin 25.1.0"}'],
  ["system", '{"release":"6.12.9-200-cloud"}'],
  ["uuid", '{"thread":"0198c2de-7a11-4c3e-9b52-1f0e5d6a7b8c"}'],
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

  it("reads a Session's own home folder under a placeholder as Maia's, not a host home", () => {
    const own =
      '{"PI_CODING_AGENT_DIR":"<private>/harness/pi/session_a/home/agent"}';
    expect(scanFixtureText("own.jsonl", own)).toEqual([]);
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

/** A process line whose frame opens a turn, with one catalog key set. */
const opening = (/** @type {string} */ key, /** @type {unknown} */ value) =>
  JSON.stringify({
    frame: { [key]: value, subtype: "init", type: "system" },
    process: 1,
    wire: "out",
  });

/** A process line that answers an adapter's first request, with its three lists. */
const answer = (/** @type {ReadonlyArray<string>} */ commands) =>
  JSON.stringify({
    frame: { response: { response: { agents: [], commands, models: [] } } },
    process: 1,
    wire: "out",
  });

describe("harness fixture scan catalog keys", () => {
  it.each(VENDOR_CATALOG_KEYS)(
    "reports a filled %s in the frame that opens a turn",
    (key) => {
      const filled = key === "output_style" ? "one" : ["one"];
      expect(scanFixtureText("f.jsonl", opening(key, filled))).toEqual([
        { file: "f.jsonl", kind: "catalog", line: 1 },
      ]);
      const emptied = key === "output_style" ? "" : [];
      expect(scanFixtureText("f.jsonl", opening(key, emptied))).toEqual([]);
    },
  );
});

describe("harness fixture scan catalog frames", () => {
  it("reports a filled list in the answer to the first request, wherever the frame nests it", () => {
    expect(scanFixtureText("f.jsonl", answer(["one"]))).toEqual([
      { file: "f.jsonl", kind: "catalog", line: 1 },
    ]);
    expect(scanFixtureText("f.jsonl", answer([]))).toEqual([]);
  });

  it("leaves the same keys alone outside those two frames and outside a process line", () => {
    const header = JSON.stringify({ capabilities: ["steer"], format: "v1" });
    const other = JSON.stringify({
      frame: { tools: ["one"], type: "assistant" },
      process: 1,
      wire: "out",
    });
    const written = opening("tools", ["one"]).replace('"out"', '"in"');
    expect(
      scanFixtureText("f.jsonl", [header, other, written].join("\n")),
    ).toEqual([]);
  });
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
    // The short name: a macOS host name ends in .local, which the hostname
    // rule reports too, and this test is about the host's own name.
    const short = hostname().split(".")[0] ?? "";
    const names = [`${short}-private`, "someone-else"];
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
