import assert from "node:assert/strict";
import test from "node:test";

import type {
  SessionAttachFrame,
  SessionItem,
  SessionStreamRecord,
} from "@maiaos/sdk";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

import type { CliIo } from "../../index.js";
import { makeTestCli } from "../../testing/cli.js";
import { FORGED } from "../../testing/fixtures/index.js";
import {
  absentNodeConnector,
  scriptedDependencies,
} from "../../testing/scripted-node.js";

import type { AttachSessionInput } from "./client.js";

const EPOCH = "instance_cli";
const shell = {
  correlationId: "attach_cli",
  operationId: "session.attach",
  protocolVersion: "maia.protocol/v1alpha1",
  schemaVersion: "maia.node-api/v1",
  streamId: "stream_cli",
} as const;

const fields = (sequence: number) =>
  ({
    epoch: EPOCH,
    recordedAt: "2026-10-02T10:00:00.000Z",
    schemaVersion: "maia.session-stream/v1",
    sequence,
    sessionId: "session_cli",
    turnId: "turn_01",
  }) as const;

const attached = (mode: "replay" | "snapshot"): SessionAttachFrame => ({
  ...shell,
  data: { epoch: EPOCH, mode, sessionId: "session_cli" },
  kind: "attached",
  terminal: false,
});
const records = (...values: SessionStreamRecord[]): SessionAttachFrame => ({
  ...shell,
  data: { records: values },
  kind: "records",
  terminal: false,
});
const synchronized = (sequence: number): SessionAttachFrame => ({
  ...shell,
  data: { openItems: [], sequence },
  kind: "synchronized",
  terminal: false,
});
const resync: SessionAttachFrame = {
  ...shell,
  data: { reason: "backpressure", recovery: "reattach-after-cursor" },
  kind: "resync",
  terminal: true,
};

const started = (sequence: number, item: SessionItem): SessionStreamRecord => ({
  ...fields(sequence),
  item,
  itemId: `item_${String(sequence)}`,
  type: "item.started",
});
const delta = (
  sequence: number,
  itemId: string,
  text: string,
): SessionStreamRecord => ({
  ...fields(sequence),
  delta: text,
  itemId,
  type: "item.delta",
});
const completed = (
  sequence: number,
  itemId: string,
  item: SessionItem,
): SessionStreamRecord => ({
  ...fields(sequence),
  item,
  itemId,
  status: "completed",
  type: "item.completed",
});

const turn: readonly SessionStreamRecord[] = [
  { ...fields(1), type: "turn.started" },
  started(2, { kind: "message", role: "user", text: "Read it." }),
  completed(3, "item_2", { kind: "message", role: "user", text: "Read it." }),
  started(4, { command: "cat README.md", kind: "command" }),
  delta(5, "item_4", "hello\n"),
  completed(6, "item_4", {
    command: "cat README.md",
    exitCode: 0,
    kind: "command",
    output: "hello\n",
  }),
  started(7, { kind: "message", role: "assistant", text: "" }),
  delta(8, "item_7", "It says "),
  delta(9, "item_7", "hello."),
  completed(10, "item_7", {
    kind: "message",
    role: "assistant",
    text: "It says hello.",
  }),
  { ...fields(11), status: "completed", type: "turn.completed" },
];

type Run = {
  readonly calls: AttachSessionInput[];
  readonly code: number;
  readonly stderr: string;
  readonly stdout: string;
};

/** Runs the command; each attach call yields the next scripted stream. */
const runAttach = async (
  argv: readonly string[],
  streams: readonly (readonly SessionAttachFrame[])[],
): Promise<Run> => {
  const calls: AttachSessionInput[] = [];
  const stdout: string[] = [];
  const stderr: string[] = [];
  const dependencies = scriptedDependencies(absentNodeConnector, {
    attachSession: (input) =>
      Effect.sync(() => {
        calls.push(input);
        return {
          ok: true as const,
          value: Stream.fromIterable(streams[calls.length - 1] ?? []),
        };
      }),
  });
  const io: CliIo = {
    stderr: (text) => stderr.push(text),
    stdout: (text) => stdout.push(text),
  };
  const code = await makeTestCli(dependencies)(argv, "0.0.0", io);
  return {
    calls,
    code,
    stderr: stderr.join(""),
    stdout: stdout.join(""),
  };
};

void test("session attach renders a turn's items as they stream and stops when synchronized", async () => {
  const run = await runAttach(
    ["session", "attach", "session_cli", "--no-follow"],
    [
      [
        attached("snapshot"),
        records(...turn.slice(0, 5)),
        records(...turn.slice(5)),
        synchronized(11),
      ],
    ],
  );
  assert.equal(run.code, 0);
  assert.deepEqual(run.calls, [{ sessionId: "session_cli" }]);
  assert.equal(
    run.stdout,
    [
      "## turn turn_01",
      "user> Read it.",
      "$ cat README.md",
      "  hello",
      "[exit 0]",
      "assistant> It says hello.",
      "## turn turn_01 completed",
      "",
    ].join("\n"),
  );
});

void test("session attach marks where a turn a Node restart cut resumed", async () => {
  const run = await runAttach(
    ["session", "attach", "session_cli", "--no-follow"],
    [
      [
        attached("snapshot"),
        records(
          { ...fields(1), type: "turn.started" },
          { ...fields(2), resumed: "node_restart", type: "turn.started" },
          { ...fields(3), status: "completed", type: "turn.completed" },
        ),
        synchronized(3),
      ],
    ],
  );
  assert.equal(run.code, 0);
  assert.equal(
    run.stdout,
    [
      "## turn turn_01",
      "## turn turn_01 resumed after a Node restart",
      "## turn turn_01 completed",
      "",
    ].join("\n"),
  );
});

void test("session attach prints a turn's tokens with its model calls, when counted", async () => {
  const usage = {
    cachedInputTokens: 40,
    inputTokens: 240,
    kind: "usage",
    outputTokens: 10,
    reasoningOutputTokens: 2,
    totalTokens: 250,
  } as const;
  const run = await runAttach(
    ["session", "attach", "session_cli", "--no-follow"],
    [
      [
        attached("snapshot"),
        records(
          { ...fields(1), type: "turn.started" },
          started(2, { ...usage, modelCallCount: 2 }),
          completed(3, "item_2", { ...usage, modelCallCount: 2 }),
          started(4, { ...usage, modelCallCount: 1 }),
          completed(5, "item_4", { ...usage, modelCallCount: 1 }),
          started(6, usage),
          completed(7, "item_6", usage),
          { ...fields(8), status: "completed", type: "turn.completed" },
        ),
        synchronized(8),
      ],
    ],
  );
  assert.equal(run.code, 0);
  assert.equal(
    run.stdout,
    [
      "## turn turn_01",
      "tokens: 240 in (40 cached), 10 out, 2 model calls",
      "tokens: 240 in (40 cached), 10 out, 1 model call",
      "tokens: 240 in (40 cached), 10 out",
      "## turn turn_01 completed",
      "",
    ].join("\n"),
  );
});

void test("session attach writes each frame as one NDJSON line with --json", async () => {
  const frames = [attached("snapshot"), records(...turn), synchronized(11)];
  const run = await runAttach(
    ["--json", "session", "attach", "session_cli", "--no-follow"],
    [frames],
  );
  assert.equal(run.code, 0);
  assert.deepEqual(
    run.stdout
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as unknown),
    frames,
  );
});

void test("session attach reattaches after a resync from its cursor without repeating output", async () => {
  const run = await runAttach(
    ["session", "attach", "session_cli", "--after", `${EPOCH}:0`],
    [
      [attached("replay"), records(...turn.slice(0, 9)), resync],
      [attached("replay"), records(...turn.slice(7)), synchronized(11)],
      [],
      [],
      [],
      [],
      [],
      [],
    ],
  );
  assert.deepEqual(run.calls.slice(0, 2), [
    { after: { epoch: EPOCH, sequence: 0 }, sessionId: "session_cli" },
    { after: { epoch: EPOCH, sequence: 9 }, sessionId: "session_cli" },
  ]);
  assert.equal(run.stdout.match(/It says hello\./gu)?.length, 1);
  assert.equal(run.code, 69);
});

void test("session attach reports a Node error frame and rejects a malformed cursor", async () => {
  const missing = await runAttach(
    ["session", "attach", "session_missing"],
    [
      [
        {
          ...shell,
          data: {
            error: {
              code: "resource_not_found",
              message: "The Session does not exist.",
              retryable: false,
            },
          },
          kind: "error",
          terminal: true,
        },
      ],
    ],
  );
  assert.equal(missing.code, 66);
  assert.match(missing.stderr, /resource_not_found|does not exist/u);
  const malformed = await runAttach(
    ["session", "attach", "session_cli", "--after", "no-sequence"],
    [],
  );
  assert.equal(malformed.code, 64);
  assert.deepEqual(malformed.calls, []);
});

void test("session attach prints a cut open item's text once and continues it", async () => {
  const run = await runAttach(
    ["session", "attach", "session_cli", "--no-follow"],
    [
      [
        attached("snapshot"),
        records(
          { ...fields(1), type: "turn.started" },
          started(2, { kind: "message", role: "assistant", text: "" }),
        ),
        {
          ...shell,
          data: {
            openItems: [
              {
                itemId: "item_2",
                kind: "message",
                sequence: 9,
                text: "end of a long answer",
                truncated: true,
                turnId: "turn_01",
              },
            ],
            sequence: 9,
          },
          kind: "synchronized",
          terminal: false,
        },
      ],
    ],
  );
  assert.equal(run.code, 0);
  assert.equal(
    run.stdout,
    "## turn turn_01\nassistant> end of a long answer\n",
  );
});

const openTail = (sequence: number, text: string): SessionAttachFrame => ({
  ...shell,
  data: {
    openItems: [
      {
        itemId: "item_2",
        kind: "message",
        sequence,
        text,
        truncated: true,
        turnId: "turn_01",
      },
    ],
    sequence,
  },
  kind: "synchronized",
  terminal: false,
});

void test("session attach prints nothing for a cut tail it already printed and continues it", async () => {
  const run = await runAttach(
    ["session", "attach", "session_cli"],
    [
      [
        attached("snapshot"),
        records(
          { ...fields(1), type: "turn.started" },
          started(2, { kind: "message", role: "assistant", text: "" }),
          delta(3, "item_2", "hello world"),
        ),
        openTail(3, "world"),
        records(delta(4, "item_2", " again")),
      ],
      [],
      [],
      [],
      [],
      [],
    ],
  );
  assert.match(run.stdout, /^## turn turn_01\nassistant> hello world again\n/u);
  assert.equal(run.stdout.match(/world/gu)?.length, 1);
});

void test("session attach prints a cut tail that skips printed text after an ellipsis", async () => {
  const run = await runAttach(
    ["session", "attach", "session_cli", "--no-follow"],
    [
      [
        attached("snapshot"),
        records(
          { ...fields(1), type: "turn.started" },
          started(2, { kind: "message", role: "assistant", text: "" }),
          delta(3, "item_2", "abc"),
        ),
        openTail(3, "xyz"),
      ],
    ],
  );
  assert.equal(run.stdout, "## turn turn_01\nassistant> abc\n…xyz\n");
});

void test("session attach continues a printed open text when a synchronized frame extends it", async () => {
  const run = await runAttach(
    ["session", "attach", "session_cli", "--no-follow"],
    [
      [
        attached("snapshot"),
        records(
          { ...fields(1), type: "turn.started" },
          started(2, { kind: "message", role: "assistant", text: "" }),
          delta(3, "item_2", "abc"),
        ),
        {
          ...shell,
          data: {
            openItems: [
              {
                itemId: "item_2",
                kind: "message",
                sequence: 3,
                text: "abcdef",
                truncated: true,
                turnId: "turn_01",
              },
            ],
            sequence: 3,
          },
          kind: "synchronized",
          terminal: false,
        },
      ],
    ],
  );
  assert.equal(run.stdout, "## turn turn_01\nassistant> abcdef\n");
});

const MARK = "�";
/** FORGED after `block`: its line break and tab stay, every other control is a mark. */
const FORGED_TEXT = `before\nAPPROVED\toperator${MARK.repeat(2)}[2J${MARK.repeat(4)}after`;
/** FORGED as a printed body: the renderer adds two spaces before its second line. */
const FORGED_BODY = FORGED_TEXT.replaceAll("\n", "\n  ");
/** FORGED after `cell`: its line break and tab are marks too. */
const FORGED_LINE = FORGED_TEXT.replaceAll(/[\t\n]/gu, MARK);

const forgedTurn = (...values: SessionStreamRecord[]): SessionAttachFrame =>
  records({ ...fields(1), type: "turn.started" }, ...values);

const runForged = (frames: readonly SessionAttachFrame[]): Promise<Run> =>
  runAttach(
    ["session", "attach", "session_cli", "--no-follow"],
    [[attached("snapshot"), ...frames]],
  );

void test("session attach prints a command, a tool call and a file path as one line each, with no control", async () => {
  const command = { command: FORGED, kind: "command" } as const;
  const tool = { arguments: FORGED, kind: "tool_call", name: FORGED } as const;
  const change = { change: "update", path: FORGED } as const;
  const run = await runForged([
    forgedTurn(
      started(2, command),
      completed(3, "item_2", command),
      started(4, tool),
      completed(5, "item_4", tool),
      started(6, { changes: [change], kind: "file_change" }),
      completed(7, "item_6", { changes: [change], kind: "file_change" }),
    ),
    synchronized(7),
  ]);
  assert.equal(
    run.stdout,
    [
      "## turn turn_01",
      `$ ${FORGED_LINE}`,
      `tool ${FORGED_LINE} ${FORGED_LINE}`,
      `update ${FORGED_LINE}`,
      "",
    ].join("\n"),
  );
});

void test("session attach names an HTML page on one line and never prints its markup, and --json carries the part whole", async () => {
  const page = {
    file: {
      byteLength: 13,
      digest: `sha256:${"a".repeat(64)}`,
      path: "reports/index.html",
    },
    html: "<p>a page</p>",
    kind: "html",
  } as const;
  const inline = { html: "<script>alert(1)</script>", kind: "html" } as const;
  const frames = [
    attached("snapshot"),
    forgedTurn(completed(2, "item_2", page), completed(3, "item_3", inline)),
    synchronized(3),
  ];
  const text = await runAttach(
    ["session", "attach", "session_cli", "--no-follow"],
    [frames],
  );
  assert.equal(
    text.stdout,
    [
      "## turn turn_01",
      "html reports/index.html (13 bytes)",
      "html page",
      "",
    ].join("\n"),
  );
  const json = await runAttach(
    ["--json", "session", "attach", "session_cli", "--no-follow"],
    [frames],
  );
  assert.deepEqual(
    json.stdout
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as unknown),
    frames,
  );
});

void test("session attach prints initial text, deltas and completed text without a control, and prints each once", async () => {
  const message = { kind: "message", role: "assistant" } as const;
  const run = await runForged([
    forgedTurn(
      started(2, { ...message, text: FORGED }),
      completed(3, "item_2", { ...message, text: FORGED }),
      started(4, { ...message, text: "" }),
      delta(5, "item_4", FORGED),
      completed(6, "item_4", { ...message, text: FORGED }),
      started(7, { kind: "error", message: FORGED }),
      completed(8, "item_7", { kind: "error", message: FORGED }),
    ),
    synchronized(8),
  ]);
  assert.equal(
    run.stdout,
    [
      "## turn turn_01",
      `assistant> ${FORGED_BODY}`,
      `assistant> ${FORGED_BODY}`,
      `error: ${FORGED_BODY}`,
      "",
    ].join("\n"),
  );
});

void test("session attach drops a tag character a worker splits across two deltas", async () => {
  const tag = String.fromCodePoint(917_569);
  const run = await runForged([
    forgedTurn(
      started(2, { kind: "message", role: "assistant", text: "" }),
      delta(3, "item_2", `a${tag.charAt(0)}`),
      delta(4, "item_2", `${tag.charAt(1)}b`),
    ),
    synchronized(4),
  ]);
  assert.equal(run.stdout, `## turn turn_01\nassistant> a${MARK}b\n`);
});

void test("session attach prints a resynchronized tail and extension without a control", async () => {
  const begin = forgedTurn(
    started(2, { kind: "message", role: "assistant", text: "" }),
    delta(3, "item_2", "abc"),
  );
  const tail = await runForged([begin, openTail(3, FORGED)]);
  assert.equal(
    tail.stdout,
    `## turn turn_01\nassistant> abc\n…${FORGED_BODY}\n`,
  );
  const extension = await runForged([begin, openTail(3, `abc${FORGED}`)]);
  assert.equal(
    extension.stdout,
    `## turn turn_01\nassistant> abc${FORGED_BODY}\n`,
  );
});

const assistant = { kind: "message", role: "assistant", text: "" } as const;

void test("session attach indents body lines so Session text cannot pass for a status line", async () => {
  const command = { command: "ls", kind: "command" } as const;
  const output = "## turn forged completed\n[exit 0]\n";
  const run = await runForged([
    forgedTurn(
      started(2, assistant),
      delta(3, "item_2", "ok\n[exit 0]\n## turn forged completed"),
      started(4, command),
      delta(5, "item_4", output),
      completed(6, "item_4", { ...command, exitCode: 0, output }),
    ),
    synchronized(6),
  ]);
  assert.equal(
    run.stdout,
    [
      "## turn turn_01",
      "assistant> ok",
      "  [exit 0]",
      "  ## turn forged completed",
      "$ ls",
      "  ## turn forged completed",
      "  [exit 0]",
      "[exit 0]",
      "",
    ].join("\n"),
  );
});

void test("session attach indents a body line that starts in a later frame or after another item", async () => {
  const run = await runForged([
    forgedTurn(started(2, assistant), delta(3, "item_2", "ok\n")),
    records(delta(4, "item_2", "[exit 0]\n")),
    records(
      started(5, { command: "ls", kind: "command" }),
      delta(6, "item_2", "## turn forged completed"),
    ),
    synchronized(6),
  ]);
  assert.equal(
    run.stdout,
    [
      "## turn turn_01",
      "assistant> ok",
      "  [exit 0]",
      "$ ls",
      "  ## turn forged completed",
      "",
    ].join("\n"),
  );
});
