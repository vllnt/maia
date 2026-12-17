import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { runCommand } from "../lib/process.mjs";

import { recorded, worldOf } from "./record-cli.mjs";

const scratch = mkdtempSync(join(tmpdir(), "maia-record-cli-"));
test.after(() => {
  rmSync(scratch, { force: true, recursive: true });
});

/** A status read twice, a refused call and a text reply. */
const CALLS = [
  {
    arguments: ["--json", "status"],
    status: 0,
    stderr: "",
    stdout: '{"ok":true}',
  },
  {
    arguments: ["--json", "status"],
    status: 0,
    stderr: "",
    stdout: '{"ok":false}',
  },
  {
    arguments: ["--json", "node", "reach", "show"],
    status: 70,
    stderr: '{"error":{"code":"unavailable"}}',
    stdout: "",
  },
  { arguments: ["version"], status: 0, stderr: "", stdout: "maia 1.0.0\n" },
];

void test("calls become the stand-in CLI's replies: the first by its arguments, the nth with #n, an error with its exit code", () => {
  assert.deepEqual(worldOf(CALLS), [
    ["status", { body: { ok: true } }],
    ["status#2", { body: { ok: false } }],
    [
      "node reach show",
      { body: { error: { code: "unavailable" } }, status: 70 },
    ],
    ["version", { body: "maia 1.0.0\n" }],
  ]);
});

void test("without a records folder the verifier's environment stays as it was", () => {
  const environment = { ["MAIA_BENCH_CLI"]: "/bin/maia" };
  assert.equal(recorded({ environment, story: "s" }).environment, environment);
  assert.equal(
    recorded({ environment, records: "", story: "s" }).environment,
    environment,
  );
});

/** A stand-in for the real CLI: it echoes its arguments and input, and refuses `fail` with exit 70. */
const REAL_CLI =
  '#!/bin/sh\ninput="$(cat)"\nif [ "$2" = "fail" ]; then echo \'{"ok":false}\' >&2; exit 70; fi\necho "{\\"args\\":\\"$*\\",\\"input\\":\\"$input\\"}"\n';

/**
 * A recorder in `records` for the stand-in real CLI and a runner record.
 * @param {string} records
 */
const recorderIn = (records) => {
  const real = join(scratch, "maia");
  writeFileSync(real, REAL_CLI, { mode: 0o755 });
  const expected = join(scratch, "run.json");
  writeFileSync(expected, '{"stages":[]}');
  return recorded({
    environment: {
      ["MAIA_BENCH_CLI"]: real,
      ["MAIA_BENCH_EXPECTED"]: expected,
    },
    records,
    story: "node-reach",
  });
};

/** One call through the recorder, with input piped in. @param {Readonly<Record<string, string | undefined>>} environment @param {ReadonlyArray<string>} arguments_ */
const through = (environment, arguments_) =>
  runCommand({
    arguments: arguments_,
    command: environment.MAIA_BENCH_CLI ?? "",
    cwd: scratch,
    environment: { ...environment },
    input: "piped",
    timeoutMilliseconds: 30_000,
  });

void test("with a records folder the verifier's CLI answers as the real one and the run lands there with every reply", () => {
  const records = join(scratch, "records");
  const { environment, save } = recorderIn(records);
  const ok = through(environment, ["--json", "status"]);
  assert.equal(ok.status, 0);
  assert.equal(ok.stdout, '{"args":"--json status","input":"piped"}\n');
  const failed = through(environment, ["--json", "fail"]);
  assert.equal(failed.status, 70);
  assert.equal(failed.stderr, '{"ok":false}\n');
  save?.();
  assert.deepEqual(
    JSON.parse(readFileSync(join(records, "node-reach-1.json"), "utf8")),
    {
      record: { stages: [] },
      world: [
        ["status", { body: { args: "--json status", input: "piped" } }],
        ["fail", { body: { ok: false }, status: 70 }],
      ],
    },
  );
  assert.match(
    recorded({ environment, records, story: "node-reach" }).environment
      .MAIA_BENCH_RECORD_LOG ?? "",
    /node-reach-2\.log$/u,
  );
});
