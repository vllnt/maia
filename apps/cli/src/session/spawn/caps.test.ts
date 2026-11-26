import assert from "node:assert/strict";
import test from "node:test";

import * as Effect from "effect/Effect";

import { type CliIo, makeCli } from "../../index.js";
import {
  absentNodeConnector,
  NO_REMOTE_NODES,
  type ScriptedAnswer,
  scriptedCall,
  scriptedDependencies,
} from "../../testing/scripted-node.js";

const at = "2026-11-25T10:00:00.000Z";
const raised = { concurrency: 8, depth: 5, fanOut: 16 } as const;
const current = {
  caps: { concurrency: 4, depth: 3, fanOut: 8 },
  revision: "0",
  source: "default",
} as const;
const shown = { caps: current, method: "session.spawn-caps.show" } as const;
const change = {
  caps: raised,
  commandId: "command_caps",
  expectedRevision: "0",
} as const;
const confirmation = {
  ...change,
  inputDigest: "d".repeat(64),
  proof: "p".repeat(43),
  validUntil: "2026-11-25T10:00:30.000Z",
} as const;
const previewed = {
  ...confirmation,
  current,
  method: "session.spawn-caps.preview",
} as const;
const confirmed = {
  caps: { caps: raised, revision: "1", source: "node", updatedAt: at },
  delivery: "new",
  method: "session.spawn-caps.confirm",
  receipt: {
    actorId: "actor_local_user",
    aggregateRevision: "1",
    commandId: "command_caps",
    createdAt: at,
    eventCursor: "7",
    method: "session.spawn-caps.confirm",
    receiptId: "receipt_caps",
    schemaVersion: 1,
    state: "succeeded",
    target: { id: "node", type: "session-spawn-caps" },
    updatedAt: at,
  },
} as const;
const SET = [
  "session",
  "spawn-caps",
  "set",
  "--max-depth",
  "5",
  "--max-fan-out",
  "16",
  "--max-concurrency",
  "8",
  "--expected-revision",
  "0",
  "--command-id",
  "command_caps",
] as const;

const field = (value: unknown, name: string): unknown =>
  typeof value === "object" && value !== null
    ? Reflect.get(value, name)
    : undefined;

/** The CLI over one scripted Node that answers by method and records each request; stdin is `input` as JSON. */
const fixture = (
  answers: ReadonlyMap<string, ScriptedAnswer>,
  input: unknown = previewed,
) => {
  const requests: unknown[] = [];
  const stdout: string[] = [];
  const stderr: string[] = [];
  const io: CliIo = {
    stderr: (text) => {
      stderr.push(text);
    },
    stdin: () => Effect.succeed(JSON.stringify(input)),
    stdout: (text) => {
      stdout.push(text);
    },
  };
  const call = scriptedCall(
    (payload) =>
      answers.get(String(field(payload, "method"))) ?? {
        error: {
          code: "command_not_implemented",
          message: "Not scripted.",
          retryable: false,
        },
        ok: false,
      },
    requests,
  );
  const cli = makeCli(
    scriptedDependencies(absentNodeConnector, { ...NO_REMOTE_NODES, call }),
  );
  return {
    requests,
    run: (argv: readonly string[]) => Effect.runPromise(cli(argv, "0.0.0", io)),
    stderr: () => stderr.join(""),
    stdout: () => stdout.join(""),
  };
};

const answers: ReadonlyMap<string, ScriptedAnswer> = new Map([
  ["session.spawn-caps.confirm", { ok: true, result: confirmed }],
  ["session.spawn-caps.preview", { ok: true, result: previewed }],
  ["session.spawn-caps.show", { ok: true, result: shown }],
]);

void test("spawn-caps show reads the caps the addressed Node holds children to", async () => {
  const json = fixture(answers);
  assert.equal(await json.run(["--json", "session", "spawn-caps", "show"]), 0);
  assert.deepEqual(json.requests, [
    { method: "session.spawn-caps.show", parameters: {} },
  ]);
  assert.deepEqual(JSON.parse(json.stdout()), {
    ok: true,
    result: { command: "session.spawn-caps.show", result: shown },
  });
  const text = fixture(answers);
  assert.equal(await text.run(["session", "spawn-caps", "show"]), 0);
  assert.match(text.stdout(), /^Depth: +3$/mu);
  assert.match(text.stdout(), /^Fan-out: +8$/mu);
  assert.match(text.stdout(), /^Concurrency: +4$/mu);
  assert.match(text.stdout(), /^Source: +default$/mu);
});

void test("spawn-caps set --dry-run previews the new caps beside the current ones and changes nothing", async () => {
  const output = fixture(answers);
  assert.equal(await output.run([...SET, "--dry-run"]), 0);
  assert.deepEqual(output.requests, [
    { method: "session.spawn-caps.preview", parameters: change },
  ]);
  assert.match(output.stdout(), /^Depth: +3 -> 5$/mu);
  assert.match(output.stdout(), /^Fan-out: +8 -> 16$/mu);
  assert.match(output.stdout(), /^Concurrency: +4 -> 8$/mu);
  assert.equal(output.stdout().includes(confirmation.proof), false);
});

void test("spawn-caps set --yes confirms the preview it minted under its own receipt", async () => {
  const output = fixture(answers);
  assert.equal(
    await output.run(["--json", ...SET, "--yes"]),
    0,
    output.stderr(),
  );
  assert.deepEqual(output.requests, [
    { method: "session.spawn-caps.preview", parameters: change },
    { method: "session.spawn-caps.confirm", parameters: confirmation },
  ]);
  assert.deepEqual(JSON.parse(output.stdout()), {
    ok: true,
    result: { command: "session.spawn-caps.confirm", result: confirmed },
  });
});

void test("spawn-caps set --confirm-stdin confirms a piped preview without a second preview", async () => {
  const output = fixture(answers);
  assert.equal(
    await output.run(["session", "spawn-caps", "set", "--confirm-stdin"]),
    0,
    output.stderr(),
  );
  assert.deepEqual(output.requests, [
    { method: "session.spawn-caps.confirm", parameters: confirmation },
  ]);
  assert.match(output.stdout(), /^Receipt: +receipt_caps$/mu);
});

void test("spawn-caps set reports the Node's refusal of a stale revision", async () => {
  const output = fixture(
    new Map([
      ...answers,
      [
        "session.spawn-caps.preview",
        {
          error: {
            code: "storage_conflict",
            message:
              "The spawn caps stand at revision 1, not the expected revision 0.",
            retryable: true,
          },
          ok: false,
        },
      ],
    ]),
  );
  assert.equal(await output.run(["--json", ...SET, "--yes"]), 75);
  assert.match(output.stderr(), /stand at revision 1/u);
  assert.equal(output.requests.length, 1);
});

void test("spawn-caps refuses bad input before any request", async () => {
  const output = fixture(answers);
  const without = (option: string) => {
    const index = SET.indexOf(option as (typeof SET)[number]);
    return [...SET.slice(0, index), ...SET.slice(index + 2)];
  };
  const codes = await Promise.all(
    [
      [...SET.map((word) => (word === "5" ? "9" : word)), "--yes"],
      [...SET.map((word) => (word === "16" ? "0" : word)), "--yes"],
      [...SET.map((word) => (word === "8" ? "x" : word)), "--yes"],
      [...without("--max-fan-out"), "--yes"],
      [...without("--expected-revision"), "--yes"],
      [...SET, "extra", "--yes"],
      [...SET],
      [...SET, "--confirm-stdin"],
      ["session", "spawn-caps", "show", "--max-depth", "3"],
    ].map((argv) => output.run(argv)),
  );
  assert.deepEqual(
    codes,
    codes.map(() => 64),
  );
  assert.deepEqual(output.requests, []);
});
