import assert from "node:assert/strict";
import test from "node:test";

import { Effect } from "effect";

import type { CliDependencies } from "../index.js";
import { makeCallClient, makeCliNodeOperations } from "../local-node/index.js";
import { makeTestCli } from "../testing/cli.js";
import { scriptedCall } from "../testing/scripted-node.js";

const run = async (
  argv: readonly string[],
  value: unknown,
  seen: unknown[],
) => {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const code = await makeTestCli({
    call: scriptedCall((payload) => {
      seen.push(payload);
      return { ok: true, result: value };
    }),
  } as CliDependencies)(argv, "0.0.0", {
    stderr: (text) => stderr.push(text),
    stdout: (text) => stdout.push(text),
  });
  return { code, stderr: stderr.join(""), stdout: stdout.join("") };
};

/** A connector that fails and counts every attempt: bad input must never reach it. */
const runWithNodeDown = async (argv: readonly string[]) => {
  const stderr: string[] = [];
  const stdout: string[] = [];
  let connects = 0;
  const call = makeCallClient(
    makeCliNodeOperations({
      connector: () => {
        connects += 1;
        return Effect.fail(new Error("No Node in this test."));
      },
      discoveryOptions: {},
    }),
  ).call;
  const code = await makeTestCli({ call } as CliDependencies)(argv, "0.0.0", {
    stderr: (text) => stderr.push(text),
    stdout: (text) => stdout.push(text),
  });
  return { calls: connects, code, stderr: stderr.join("") };
};

const SESSION = `session_${"a".repeat(32)}`;
const CURSOR_0 = "ev1.AAAAAAAAAAAAAAAAAAAAAAAA";
const CURSOR_7 = "ev1.BBBBBBBBBBBBBBBBBBBBBBBB";
const CURSOR_OLD = "ev1.CCCCCCCCCCCCCCCCCCCCCCCC";

const emptyPage = {
  events: [],
  head: "7",
  method: "events.read",
  next: CURSOR_7,
  oldest: "1",
  status: "ok",
};

const event = {
  id: "event_01ARZ3NDEKTSV4RRFFQ69G5FAV",
  kind: "session.activity.changed",
  node: "node_01",
  payload: { from: "idle", to: "working" },
  schemaVersion: "maia.event.v2",
  seq: "7",
  source: "session",
  subject: { id: SESSION, seq: "3", type: "session-activity" },
  ts: "2026-11-03T09:00:00.000Z",
  v: 1,
};

const populatedPage = { ...emptyPage, events: [event] };

/** The standard envelope: the response nests, unchanged, under the command. */
const envelopeOf = (value: unknown): unknown => ({
  ok: true,
  result: { command: "events.read", result: value },
});

void test("events read maps its flags to the operation's parameters, and an empty page exits 0", async () => {
  const seen: unknown[] = [];
  const { code, stderr, stdout } = await run(
    [
      "--json",
      "events",
      "read",
      "--since",
      CURSOR_7,
      "--limit",
      "5",
      "--kind",
      "session.activity.changed",
      "--kind",
      "session.stopped",
      "--subject",
      `session-activity:${SESSION}`,
    ],
    emptyPage,
    seen,
  );
  assert.equal(code, 0, stderr);
  assert.equal(stderr, "");
  assert.deepEqual(seen, [
    {
      method: "events.read",
      parameters: {
        kinds: ["session.activity.changed", "session.stopped"],
        limit: 5,
        since: CURSOR_7,
        subject: { id: SESSION, type: "session-activity" },
      },
    },
  ]);
  assert.deepEqual(JSON.parse(stdout), envelopeOf(emptyPage));
});

void test("events read exits 0 for every result status and prints the response unchanged", async () => {
  const seen: unknown[] = [];
  const reset = {
    head: "9",
    method: "events.read",
    next: CURSOR_0,
    oldest: "5",
    reason: "position_pruned",
    status: "cursor_reset_required",
  };
  const invalid = { method: "events.read", status: "invalid_cursor" };
  const results = await Promise.all(
    [reset, invalid].map((value) =>
      run(["--json", "events", "read", "--since", CURSOR_OLD], value, seen),
    ),
  );
  assert.deepEqual(
    results.map(({ code }) => code),
    [0, 0],
  );
  assert.deepEqual(
    results.map(({ stderr, stdout }) => [
      stderr,
      JSON.parse(stdout) as unknown,
    ]),
    [
      ["", envelopeOf(reset)],
      ["", envelopeOf(invalid)],
    ],
  );
});

void test("events read returns a populated page in the nested envelope and prints its events as text", async () => {
  const seen: unknown[] = [];
  const json = await run(["--json", "events", "read"], populatedPage, seen);
  assert.deepEqual([json.code, json.stderr], [0, ""]);
  assert.deepEqual(JSON.parse(json.stdout), envelopeOf(populatedPage));
  const text = await run(["events", "read"], populatedPage, seen);
  assert.deepEqual(
    [text.code, text.stderr, text.stdout],
    [
      0,
      "",
      `7\tsession.activity.changed\t${SESSION}\t${event.ts}\nnext ${CURSOR_7}\n`,
    ],
  );
});

void test("events read rejects bad input with exit 64 before any request, even with the Node down", async () => {
  const bad = [
    ["--limit", "101"],
    ["--subject", "session-activity"],
    ["--subject", `session:${SESSION}`],
    ["--subject", `session-activity:${"x".repeat(129)}`],
    ["--subject", "session-activity:not valid"],
    ["--kind", "no.such.kind"],
    ["--kind", "session.activity.changed,no.such.kind"],
    ["--since", "not-a-cursor!"],
  ];
  const results = await Promise.all(
    bad.map((flags) => runWithNodeDown(["events", "read", ...flags])),
  );
  assert.deepEqual(
    results.map(({ code }) => code),
    bad.map(() => 64),
  );
  assert.deepEqual(
    results.map(({ calls }) => calls),
    bad.map(() => 0),
  );
  assert.ok(results.every(({ stderr }) => stderr !== ""));
  // Control: valid input does reach the connector, so a count of 0 means something.
  const valid = await runWithNodeDown(["events", "read"]);
  assert.deepEqual([valid.calls, valid.code], [1, 69]);
});

void test("events read accepts a registered internal kind as a filter", async () => {
  const seen: unknown[] = [];
  const { code } = await run(
    ["--json", "events", "read", "--kind", "session.stopped"],
    emptyPage,
    seen,
  );
  assert.equal(code, 0);
  assert.deepEqual(seen, [
    { method: "events.read", parameters: { kinds: ["session.stopped"] } },
  ]);
});
