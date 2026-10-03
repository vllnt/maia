import assert from "node:assert/strict";
import test from "node:test";

import type {
  SessionAttachFrame,
  SessionItem,
  SessionStreamRecord,
} from "@maiaos/sdk";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

import type { CliIo } from "../index.js";
import { makeTestCli } from "../testing/cli.js";
import {
  absentNodeConnector,
  scriptedDependencies,
} from "../testing/scripted-node.js";

import type { AttachSessionInput } from "./attach-client.js";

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
      "hello",
      "[exit 0]",
      "assistant> It says hello.",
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

void test("session attach keeps a long streamed text whole when completion repeats it", async () => {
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
