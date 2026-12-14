import assert from "node:assert/strict";
import test from "node:test";

import * as Effect from "effect/Effect";

import { type CliIo, makeCli } from "../../index.js";
import {
  exactReference,
  NO_REMOTE_NODES,
  type ScriptedAnswer,
  scriptedCall,
  scriptedConnection,
  scriptedConnector,
  scriptedDependencies,
  scriptedTransport,
} from "../../testing/scripted-node.js";

const at = "2026-12-07T23:00:00.000Z";
const running = {
  id: "task_01",
  kind: "shell",
  label: "sleep 60; echo done",
  marked: true,
  startedAt: at,
  state: "running",
  stoppable: true,
} as const;
const ended = {
  endedAt: "2026-12-07T23:01:00.000Z",
  id: "task_02",
  kind: "monitor",
  label: "watch CI",
  marked: false,
  startedAt: at,
  state: "completed",
  stoppable: false,
} as const;
const listed = {
  jobs: [running, ended],
  method: "session.background.list",
  observed: true,
  observedAt: at,
  sessionId: "session_01",
} as const;
const command = {
  commandId: "command_bg",
  jobId: "task_01",
  sessionId: "session_01",
} as const;
const confirmation = {
  ...command,
  inputDigest: "d".repeat(64),
  proof: "p".repeat(43),
  validUntil: "2026-12-07T23:00:30.000Z",
} as const;
const previewed = {
  ...confirmation,
  job: running,
  method: "session.background.cancel.preview",
} as const;
const confirmed = {
  ...command,
  delivery: "new",
  method: "session.background.cancel.confirm",
  receipt: {
    actorId: "actor_local_user",
    aggregateRevision: "1",
    commandId: "command_bg",
    createdAt: at,
    eventCursor: "9",
    method: "session.background.cancel.confirm",
    receiptId: "receipt_bg",
    schemaVersion: 1,
    state: "succeeded",
    target: { id: "session_01", type: "session-background" },
    updatedAt: at,
  },
} as const;
const STOP = [
  "session",
  "background",
  "stop",
  "task_01",
  "--session",
  "session_01",
  "--command-id",
  "command_bg",
] as const;

const field = (value: unknown, name: string): unknown =>
  typeof value === "object" && value !== null
    ? Reflect.get(value, name)
    : undefined;

/** The CLI over one scripted Node that resolves each reference as its ID, answers by method and records each other request; stdin is `input` as JSON. */
const fixture = (
  answers: ReadonlyMap<string, ScriptedAnswer>,
  input: unknown = previewed,
) => {
  const requests: unknown[] = [];
  const seen: unknown[] = [];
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
  const answer = (payload: unknown): ScriptedAnswer => {
    const exact = exactReference(payload);
    if (exact !== undefined) return exact;
    requests.push(payload);
    return (
      answers.get(String(field(payload, "method"))) ?? {
        error: {
          code: "command_not_implemented",
          message: "Not scripted.",
          retryable: false,
        },
        ok: false,
      }
    );
  };
  const cli = makeCli(
    scriptedDependencies(
      scriptedConnector(scriptedConnection(scriptedTransport(answer, seen))),
      { ...NO_REMOTE_NODES, call: scriptedCall(answer, seen) },
    ),
  );
  return {
    requests,
    run: (argv: readonly string[]) => Effect.runPromise(cli(argv, "0.0.0", io)),
    stderr: () => stderr.join(""),
    stdout: () => stdout.join(""),
  };
};

const answers: ReadonlyMap<string, ScriptedAnswer> = new Map([
  ["session.background.cancel.confirm", { ok: true, result: confirmed }],
  ["session.background.cancel.preview", { ok: true, result: previewed }],
  ["session.background.list", { ok: true, result: listed }],
]);

void test("background list shows the Session's jobs with their state, wait and stop", async () => {
  const json = fixture(answers);
  assert.equal(
    await json.run([
      "--json",
      "session",
      "background",
      "list",
      "--session",
      "session_01",
    ]),
    0,
  );
  assert.deepEqual(json.requests, [
    {
      method: "session.background.list",
      parameters: { sessionId: "session_01" },
    },
  ]);
  assert.deepEqual(JSON.parse(json.stdout()), {
    ok: true,
    result: { command: "session.background.list", result: listed },
  });
  const text = fixture(answers);
  assert.equal(
    await text.run([
      "session",
      "background",
      "list",
      "--session",
      "session_01",
    ]),
    0,
  );
  assert.match(text.stdout(), /^Working · 1 background job$/mu);
  assert.match(
    text.stdout(),
    /^task_01\tshell\trunning\twaits\tstoppable\t.+\tsleep 60; echo done$/mu,
  );
  assert.match(text.stdout(), /^task_02\tmonitor\tcompleted\t-\t-\t/mu);
});

void test("background list says when no harness of the Session runs on this Node", async () => {
  const output = fixture(
    new Map([
      [
        "session.background.list",
        { ok: true, result: { ...listed, jobs: [], observed: false } },
      ],
    ]),
  );
  assert.equal(
    await output.run([
      "session",
      "background",
      "list",
      "--session",
      "session_01",
    ]),
    0,
  );
  assert.match(
    output.stdout(),
    /No harness of this Session runs on this Node/u,
  );
});

void test("background stop --dry-run previews the one job a stop ends and stops nothing", async () => {
  const output = fixture(answers);
  assert.equal(await output.run([...STOP, "--dry-run"]), 0, output.stderr());
  assert.deepEqual(output.requests, [
    { method: "session.background.cancel.preview", parameters: command },
  ]);
  assert.match(output.stdout(), /^Job: +task_01$/mu);
  assert.match(output.stdout(), /^Label: +sleep 60; echo done$/mu);
  assert.equal(output.stdout().includes(confirmation.proof), false);
});

void test("background stop --yes confirms the preview it minted under its own receipt", async () => {
  const output = fixture(answers);
  assert.equal(
    await output.run(["--json", ...STOP, "--yes"]),
    0,
    output.stderr(),
  );
  assert.deepEqual(output.requests, [
    { method: "session.background.cancel.preview", parameters: command },
    { method: "session.background.cancel.confirm", parameters: confirmation },
  ]);
  assert.deepEqual(JSON.parse(output.stdout()), {
    ok: true,
    result: { command: "session.background.cancel.confirm", result: confirmed },
  });
});

void test("background stop --confirm-stdin confirms a piped preview without a second preview", async () => {
  const output = fixture(answers);
  assert.equal(
    await output.run(["session", "background", "stop", "--confirm-stdin"]),
    0,
    output.stderr(),
  );
  assert.deepEqual(output.requests, [
    { method: "session.background.cancel.confirm", parameters: confirmation },
  ]);
  assert.match(output.stdout(), /^Receipt: +receipt_bg$/mu);
});

void test("background stop reports a harness that offers no stop of one job", async () => {
  const output = fixture(
    new Map([
      ...answers,
      [
        "session.background.cancel.preview",
        {
          error: {
            code: "command_not_implemented",
            message:
              "This Session's harness offers no way to stop one background job; stop the Session instead.",
            retryable: false,
          },
          ok: false,
        },
      ],
    ]),
  );
  assert.notEqual(await output.run(["--json", ...STOP, "--yes"]), 0);
  assert.match(output.stderr(), /offers no way to stop one background job/u);
  assert.equal(output.requests.length, 1);
});

void test("background refuses bad input before any request", async () => {
  const output = fixture(answers);
  const codes = await Promise.all(
    [
      ["session", "background", "list"],
      ["session", "background", "list", "session_01"],
      ["session", "background", "list", "--session", "session_01", "extra"],
      ["session", "background", "stop", "task_01", "--yes"],
      [...STOP, "--confirm-stdin"],
      [...STOP],
    ].map((argv) => output.run(argv)),
  );
  assert.equal(
    codes.every((code) => code !== 0),
    true,
  );
  assert.deepEqual(output.requests, []);
});
