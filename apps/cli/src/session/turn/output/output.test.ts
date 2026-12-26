import assert from "node:assert/strict";
import test from "node:test";

import { INVISIBLE } from "../../../testing/fixtures/index.js";

import { formatTurnShow } from "./output.js";

void test("turn show prints a turn's tokens with its model calls, when counted", () => {
  const tokenUsage = {
    cachedInputTokens: 40,
    inputTokens: 240,
    outputTokens: 10,
    reasoningOutputTokens: 2,
    totalTokens: 250,
  };
  const show = (
    usage: typeof tokenUsage & {
      cacheWriteTokens?: number;
      contextTokens?: number;
      contextWindow?: number;
      modelCallCount?: number;
    },
  ) =>
    formatTurnShow({
      command: "turn.show",
      result: {
        contentIncluded: false,
        method: "turn.show",
        turn: {
          id: "turn_a",
          inputBytes: 4,
          responseBytes: 4,
          revision: "4",
          sessionId: "session_a",
          sessionRevision: "7",
          state: "completed",
          tokenUsage: usage,
        },
      },
    });
  assert.equal(
    show({ ...tokenUsage, modelCallCount: 2 }),
    "turn:     turn_a\nstate:    completed\nrevision: 4\nsession:  session_a\ntokens: input 240 (cached 40), output 10 (reasoning 2), total 250, model calls 2\n",
  );
  assert.equal(
    show(tokenUsage),
    "turn:     turn_a\nstate:    completed\nrevision: 4\nsession:  session_a\ntokens: input 240 (cached 40), output 10 (reasoning 2), total 250\n",
  );
  assert.equal(
    show({ ...tokenUsage, contextTokens: 150, contextWindow: 1000 }),
    "turn:     turn_a\nstate:    completed\nrevision: 4\nsession:  session_a\ntokens: input 240 (cached 40), output 10 (reasoning 2), total 250\ncontext: 150 of 1000 tokens (15%)\n",
  );
  assert.equal(show({ ...tokenUsage, contextTokens: 150 }), show(tokenUsage));
  assert.equal(
    show({ ...tokenUsage, cacheWriteTokens: 5 }),
    "turn:     turn_a\nstate:    completed\nrevision: 4\nsession:  session_a\ntokens: input 240 (cached 40, cache writes 5), output 10 (reasoning 2), total 250\n",
  );
});

/** `turn show` of a completed turn that recorded `run` and no tokens. */
const showRun = (run: {
  harness?: string;
  model?: string;
  reportedCostUsd?: number;
}) =>
  formatTurnShow({
    command: "turn.show",
    result: {
      contentIncluded: false,
      method: "turn.show",
      turn: {
        id: "turn_a",
        inputBytes: 4,
        responseBytes: 4,
        revision: "4",
        sessionId: "session_a",
        sessionRevision: "7",
        state: "completed",
        ...run,
      },
    },
  });

void test("turn show prints what ran a completed turn and its reported cost, only what it recorded", () => {
  const fields =
    "turn:     turn_a\nstate:    completed\nrevision: 4\nsession:  session_a\n";
  assert.equal(
    showRun({
      harness: "claude-code",
      model: "claude-model",
      reportedCostUsd: 0.0125,
    }),
    `${fields}run: harness claude-code, model claude-model, reported cost $0.0125\n`,
  );
  assert.equal(
    showRun({ model: "gpt-model" }),
    `${fields}run: model gpt-model\n`,
  );
  assert.equal(showRun({}), fields);
});

void test("turn show keeps the lines of its text and replaces invisible controls", () => {
  const at = "2026-09-30T08:00:00.000Z";
  assert.equal(
    formatTurnShow({
      command: "turn.show",
      result: {
        contentIncluded: true,
        method: "turn.show",
        turn: {
          createdAt: at,
          id: "turn_a",
          input: { text: `a${INVISIBLE}b\tc\nd`, type: "text" },
          revision: "1",
          schemaVersion: 1,
          sessionId: "session_a",
          sessionRevision: "4",
          state: "queued",
          updatedAt: at,
        },
      },
    }),
    "turn:     turn_a\nstate:    queued\nrevision: 1\nsession:  session_a\ninput:\na����b\tc\nd\n",
  );
});
