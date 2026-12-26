import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import test from "node:test";

import { runCommand } from "../../lib/process.mjs";

import {
  recorded,
  redacted,
  withoutFakeValues,
  worldOf,
} from "./record-cli.mjs";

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

/** A made-up token, built from plainly fake parts, mixing cases and digits. */
const PLANTED = ["Fake0Planted", "Token0Value", "0For0The0Recorder0Test"].join(
  "",
);
/** A folder as a run's scratch tree names it. */
const ROOT = join(tmpdir(), "maia-node-reach-a1b2c3");

/** A file of 2 MiB of one letter, for replies of any size up to it. */
const LETTERS = join(scratch, "letters");
writeFileSync(LETTERS, "a".repeat(2 * 1024 * 1024));

/**
 * A stand-in for the real CLI: it echoes its arguments and input, refuses
 * `fail` with exit 70, prints `PLANTED`, the home folder, the host and a
 * scratch root for `secret`, and `$3` bytes of `LETTERS` for `big`.
 */
const REAL_CLI = [
  "#!/bin/sh",
  'input="$(cat)"',
  `if [ "$2" = "fail" ]; then echo '{"ok":false}' >&2; exit 70; fi`,
  `if [ "$2" = "big" ]; then exec head -c "$3" "${LETTERS}"; fi`,
  `if [ "$2" = "secret" ]; then echo "{\\"result\\":{\\"id\\":\\"node-1\\",\\"token\\":\\"${PLANTED}\\",\\"proof\\":\\"${PLANTED}\\",\\"hostName\\":\\"planted-host\\",\\"home\\":\\"$HOME/.maia\\",\\"state\\":\\"${ROOT}/state\\",\\"note\\":\\"on $(hostname) with Bearer ${PLANTED}x and ${PLANTED}y\\",\\"grants\\":[{\\"clientSecret\\":\\"plain\\"}]}}"; exit 0; fi`,
  'echo "{\\"args\\":\\"$*\\",\\"input\\":\\"$input\\"}"',
  "",
].join("\n");

/**
 * A recorder in `records` for the stand-in real CLI and a runner record.
 * @param {string} records @param {unknown} record
 */
const recorderIn = (records, record) => {
  const real = join(scratch, "maia");
  writeFileSync(real, REAL_CLI, { mode: 0o755 });
  const expected = join(scratch, "run.json");
  writeFileSync(expected, JSON.stringify(record));
  return recorded({
    environment: {
      ["MAIA_BENCH_CLI"]: real,
      ["MAIA_BENCH_EXPECTED"]: expected,
    },
    records,
    story: "node-reach",
  });
};

/** A runner record with no stages. */
const EMPTY = { stages: [] };

/**
 * A recording's runner record and replies, as written.
 * @param {string} records @param {string} name
 * @returns {{ record: unknown; world: Array<[string, unknown]> }}
 */
const recordingIn = (records, name) => {
  /** @type {{ record: unknown; world: Array<[string, unknown]> }} */
  const recording = JSON.parse(
    readFileSync(join(records, `${name}.json`), "utf8"),
  );
  return recording;
};

/** One call through the recorder, with input piped in. @param {Readonly<Record<string, string | undefined>>} environment @param {ReadonlyArray<string>} arguments_ */
const through = (environment, arguments_) =>
  runCommand({
    arguments: arguments_,
    command: environment.MAIA_BENCH_CLI ?? "",
    cwd: scratch,
    environment: { ...environment },
    input: "piped",
    maximumBufferBytes: 8 * 1024 * 1024,
    timeoutMilliseconds: 30_000,
  });

void test("with a records folder the verifier's CLI answers as the real one and the folder gets the recording alone", () => {
  const records = join(scratch, "records");
  const { environment, save } = recorderIn(records, EMPTY);
  const ok = through(environment, ["--json", "status"]);
  assert.equal(ok.status, 0);
  assert.equal(ok.stdout, '{"args":"--json status","input":"piped"}\n');
  const failed = through(environment, ["--json", "fail"]);
  assert.equal(failed.status, 70);
  assert.equal(failed.stderr, '{"ok":false}\n');
  save?.();
  assert.deepEqual(recordingIn(records, "node-reach-1"), {
    record: { stages: [] },
    world: [
      ["status", { body: { args: "--json status", input: "piped" } }],
      ["fail", { body: { ok: false }, status: 70 }],
    ],
  });
  recorderIn(records, EMPTY).save?.();
  assert.deepEqual(readdirSync(records).toSorted(), [
    "node-reach-1.json",
    "node-reach-2.json",
  ]);
});

/** What the stand-in's `secret` reply must become in a recording. */
const SECRET_REDACTED = {
  result: {
    grants: [{ clientSecret: "<redacted>" }],
    home: "$HOME/.maia",
    hostName: "<host>",
    id: "node-1",
    note: "on <host> with Bearer <redacted> and <redacted>",
    proof: "<redacted>",
    state: "<root>/state",
    token: "<redacted>",
  },
};

void test("a planted token, the home folder, the host and a scratch root never reach the recording", () => {
  const records = join(scratch, "redacted");
  const { environment, save } = recorderIn(records, {
    bearer: PLANTED,
    stages: [{ home: join(process.env.HOME ?? "", "x"), pid: 7 }],
  });
  assert.equal(through(environment, ["--json", "secret"]).status, 0);
  save?.();
  const text = readFileSync(join(records, "node-reach-1.json"), "utf8");
  [PLANTED, "planted-host", hostname(), process.env.HOME ?? "", ROOT, "plain"]
    .filter((each) => each !== "")
    .forEach((each) => {
      assert.equal(text.includes(each), false, `the recording holds ${each}`);
    });
  assert.deepEqual(recordingIn(records, "node-reach-1"), {
    record: { bearer: "<redacted>", stages: [{ home: "$HOME/x", pid: 7 }] },
    world: [["secret", { body: SECRET_REDACTED }]],
  });
});

void test("a reply over the per-call cap fails closed, saying so, and never reaches the recording", () => {
  const records = join(scratch, "oversize");
  const { environment, save } = recorderIn(records, EMPTY);
  const big = through(environment, ["--json", "big", String(1024 * 1024 + 1)]);
  assert.equal(big.status, 1);
  assert.equal(big.stdout, "");
  assert.match(big.stderr, /`maia big \d+` printed over 1 MiB/u);
  assert.equal(through(environment, ["--json", "status"]).status, 0);
  save?.();
  const text = readFileSync(join(records, "node-reach-1.json"), "utf8");
  assert.equal(text.includes("aaaa"), false);
  assert.deepEqual(
    recordingIn(records, "node-reach-1").world.map(([key]) => key),
    ["status"],
  );
});

void test("a call that would take the recording over the total cap fails closed, saying so", () => {
  const records = join(scratch, "total");
  const { environment, save } = recorderIn(records, EMPTY);
  const near = String(1024 * 1024 - 1024);
  const calls = Array.from({ length: 5 }, () =>
    through(environment, ["--json", "big", near]),
  );
  assert.deepEqual(
    calls.map(({ status }) => status),
    [0, 0, 0, 0, 1],
  );
  assert.match(calls[4]?.stderr ?? "", /the recording would pass 4 MiB/u);
  save?.();
  assert.equal(recordingIn(records, "node-reach-1").world.length, 4);
});

void test("a plainly fake secret value never reaches a recording", () => {
  const value = `fake-header-${"0a".repeat(9)}`;
  assert.deepEqual(redacted({ body: `{"x-story-key":"${value}"}` }), {
    body: '{"x-story-key":"[secret]"}',
  });
  assert.equal(
    withoutFakeValues(`a ${value}b ${value}`),
    "a [secret]b [secret]",
  );
});

/** A stand-in CLI, by its name in the scratch folder, that prints `reply` as JSON. @param {string} name @param {unknown} reply */
const replying = (name, reply) => {
  const printed = join(scratch, `${name}.json`);
  writeFileSync(printed, JSON.stringify(reply));
  const cli = join(scratch, name);
  writeFileSync(cli, `#!/bin/sh\ncat > /dev/null\ncat '${printed}'\n`, {
    mode: 0o755,
  });
  return cli;
};

/**
 * Runs `cli` once through a secrets-echo recording with `values` as its
 * file of values, and checks that the recording is never written.
 * @param {string} cli @param {string} values @param {number} index
 */
const neverRecorded = (cli, values, index) => {
  const records = join(scratch, `secret-records-${String(index)}`);
  const { environment, save } = recorded({
    environment: {
      ["MAIA_BENCH_CLI"]: cli,
      ["MAIA_BENCH_SECRET_VALUES"]: values,
    },
    records,
    story: "secrets-echo",
  });
  assert.equal(through(environment, ["--json", "status"]).status, 0);
  assert.throws(() => save?.(), /nothing was recorded/u);
  assert.deepEqual(readdirSync(records), []);
};

void test("a recording of a secrets run that holds one of its values in any form, a form feed's break included, raw or percent-encoded, or whose values cannot be read, is never written", () => {
  const value = `fake-header-${"0b".repeat(9)}`;
  const values = join(scratch, "secret-values.json");
  writeFileSync(values, JSON.stringify({ ["header_token"]: value }), {
    mode: 0o600,
  });
  const hex = replying("maia-hex", {
    note: Buffer.from(value).toString("hex"),
    ok: true,
  });
  const feed = replying("maia-feed", {
    note: `${value.slice(0, 20)}\f${value.slice(20)}`,
  });
  const percentFeed = replying("maia-percent-feed", {
    note: `${value.slice(0, 20)}%0C${value.slice(20)}`,
  });
  /** @type {ReadonlyArray<readonly [string, string]>} */ ([
    [hex, values],
    [hex, join(scratch, "no-values.json")],
    [feed, values],
    [percentFeed, values],
  ]).forEach(([cli, path], index) => {
    neverRecorded(cli, path, index);
  });
});
