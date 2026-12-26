import assert from "node:assert/strict";
import test from "node:test";

import * as Effect from "effect/Effect";

import { makeTestCli } from "../../testing/cli.js";
import { captureIo, makeDependencies } from "../testing/dependencies.js";

const REFUSED = {
  error: {
    code: "node_unavailable",
    message: "stop after parsing",
    retryable: true,
  },
  ok: false,
} as const;

/** Runs one command; each Node operation it reaches records its input and refuses. */
const send = async (arguments_: readonly string[]) => {
  const sent: unknown[] = [];
  const record = (input: unknown) => {
    sent.push(input);
    return Effect.succeed(REFUSED);
  };
  const cli = makeTestCli(
    makeDependencies({
      cancelRunQuestion: record,
      openRunQuestion: record,
      replyRunQuestion: record,
      settleRunDispatchTerminal: record,
      showDispatch: record,
    }),
  );
  let stdinReads = 0;
  const capture = captureIo(() =>
    Effect.sync(() => {
      stdinReads += 1;
      return "the text";
    }),
  );
  const code = await cli(arguments_, "0.0.0", capture.io);
  return { code, sent, stderr: capture.stderr.join(""), stdinReads };
};

const SCOPE = [
  "--expected-run-revision",
  "4",
  "--expected-dispatch-revision",
  "3",
  "--coordinator-epoch",
  "1",
] as const;
const IN_DISPATCH = [
  "--run",
  "run_alpha",
  "--dispatch",
  "dispatch_beta",
  ...SCOPE,
] as const;
const OPEN = [
  "run",
  "question",
  "open",
  ...IN_DISPATCH,
  "--subject",
  "Which path?",
  "--body-stdin",
] as const;
const REPLY = [
  "run",
  "question",
  "reply",
  "question_gamma",
  ...IN_DISPATCH,
  "--expected-question-revision",
  "2",
  "--answer-stdin",
] as const;
const CANCEL = [
  "run",
  "question",
  "cancel",
  "question_gamma",
  ...IN_DISPATCH,
  "--expected-question-revision",
  "2",
] as const;
const SETTLE = [
  "run",
  "dispatch",
  "settle-terminal",
  "dispatch_beta",
  "--run",
  "run_alpha",
  ...SCOPE,
] as const;
const SHOW = ["run", "dispatch", "show", "--run", "run_alpha"] as const;

const scope = {
  coordinatorEpoch: 1,
  dispatchId: "dispatch_beta",
  expectedDispatchRevision: "3",
  expectedRunRevision: "4",
  runId: "run_alpha",
} as const;

void test("a Question open sends the run, the dispatch and the text read from standard input", async () => {
  const opened = await send([...OPEN, "--command-id", "command_delta"]);
  assert.deepEqual(opened.sent, [
    {
      ...scope,
      body: "the text",
      commandId: "command_delta",
      subject: "Which path?",
    },
  ]);
});

void test("a Question reply sends the Question, the dispatch and the answer read from standard input", async () => {
  const { sent } = await send(REPLY);
  assert.deepEqual(sent, [
    {
      ...scope,
      answer: "the text",
      expectedQuestionRevision: "2",
      questionId: "question_gamma",
    },
  ]);
});

void test("a Question cancel sends the Question and the dispatch it names", async () => {
  const { sent } = await send(CANCEL);
  assert.deepEqual(sent, [
    { ...scope, expectedQuestionRevision: "2", questionId: "question_gamma" },
  ]);
});

void test("a terminal dispatch settles in the run and the dispatch it names", async () => {
  const { sent } = await send(SETTLE);
  assert.deepEqual(sent, [scope]);
});

void test("a Dispatch show reads the run it names", async () => {
  const { sent } = await send(SHOW);
  assert.deepEqual(sent, ["run_alpha"]);
});

void test("a Question command without its standard-input flag names the flag and reads nothing", async () => {
  const open = await send(OPEN.filter((token) => token !== "--body-stdin"));
  const reply = await send(REPLY.filter((token) => token !== "--answer-stdin"));
  assert.deepEqual([open.code, reply.code], [64, 64]);
  assert.match(open.stderr, /Option '--body-stdin' is required\./u);
  assert.match(reply.stderr, /Option '--answer-stdin' is required\./u);
  assert.deepEqual(
    [open.sent, reply.sent, open.stdinReads, reply.stdinReads],
    [[], [], 0, 0],
  );
});

const withToken = (
  arguments_: readonly string[],
  index: number,
  token: string,
) => [...arguments_.slice(0, index), token, ...arguments_.slice(index)];

const withoutToken = (arguments_: readonly string[], index: number) => [
  ...arguments_.slice(0, index),
  ...arguments_.slice(index + 1),
];

const WRONG_POSITIONALS = [
  {
    label: "a Question open with a positional",
    tokens: withToken(OPEN, 3, "x"),
  },
  {
    label: "a Question reply without a Question",
    tokens: withoutToken(REPLY, 3),
  },
  { label: "a Question reply with two", tokens: withToken(REPLY, 4, "x") },
  {
    label: "a Question cancel without a Question",
    tokens: withoutToken(CANCEL, 3),
  },
  { label: "a Question cancel with two", tokens: withToken(CANCEL, 4, "x") },
  {
    label: "a terminal settle without a dispatch",
    tokens: withoutToken(SETTLE, 3),
  },
  { label: "a terminal settle with two", tokens: withToken(SETTLE, 4, "x") },
  {
    label: "a Dispatch show with a positional",
    tokens: withToken(SHOW, 3, "x"),
  },
] as const;

WRONG_POSITIONALS.forEach(({ label, tokens }) => {
  void test(`${label} is refused before the Node`, async () => {
    const refused = await send(tokens);
    assert.equal(refused.code, 64);
    assert.match(refused.stderr, /positional argument/u);
    assert.deepEqual([refused.sent, refused.stdinReads], [[], 0]);
  });
});
