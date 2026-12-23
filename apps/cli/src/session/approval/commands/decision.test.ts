import assert from "node:assert/strict";
import test from "node:test";

import type { Approval } from "@maiaos/sdk";

import { CliArgumentError } from "../../../command-line/index.js";

import { readDecision, resolveAnswer } from "./decision.js";

const digest = `sha256:${"d".repeat(64)}`;
const base = {
  approvalId: "approval_01",
  createdAt: "2026-10-03T12:00:00.000Z",
  executor: "codex-cli",
  expiresAt: "2026-10-03T12:10:00.000Z",
  forSessionOffered: false,
  kind: "question",
  reason: "Needs a choice.",
  requestDigest: digest,
  revision: "1",
  schemaVersion: "maia.approval/v1",
  sessionId: "session_01",
  status: "pending",
  turnId: "turn_01",
  workspaceId: "workspace_01",
} as const;
const batch: Approval = {
  ...base,
  questions: [
    {
      options: [
        { description: "A server.", label: "Postgres", optionId: "option_1" },
        { description: "A file.", label: "SQLite", optionId: "option_2" },
      ],
      question: "Which store?",
    },
    { multiSelect: true, question: "Which checks run?" },
  ],
  summary: "Which store?\n\nWhich checks run?",
};
const single: Approval = {
  ...base,
  options: [
    { label: "Postgres", optionId: "option_1" },
    { label: "SQLite", optionId: "option_2" },
  ],
  summary: "Database\nWhich one?",
};

const refusal = (message: string) => (error: unknown) =>
  error instanceof CliArgumentError && error.message === message;

void test("a decision reads its verb, its flag and its options", () => {
  const none = new Map<string, string>();
  assert.deepEqual(readDecision("approve", none, new Set()), {
    decision: "approve",
  });
  assert.deepEqual(readDecision("approve", none, new Set(["--for-session"])), {
    decision: "approve_for_session",
  });
  assert.deepEqual(readDecision("deny", none, new Set()), { decision: "deny" });
  assert.deepEqual(
    readDecision("deny", new Map([["--reason", "Not now"]]), new Set()),
    { decision: "deny", reason: "Not now" },
  );
  assert.deepEqual(
    readDecision("answer", new Map([["--option", "option_2"]]), new Set()),
    { answer: "option_2", decision: "answer" },
  );
  assert.deepEqual(
    readDecision(
      "answer",
      new Map([["--answers", '[["option_2"],["Lint","e2e"]]']]),
      new Set(),
    ),
    {
      answer: "",
      answers: [["option_2"], ["Lint", "e2e"]],
      decision: "answer",
    },
  );
});

void test("an answer takes exactly one of --text, --option and --answers", () => {
  assert.throws(
    () => readDecision("answer", new Map(), new Set()),
    refusal("Answer with one of '--text', '--option' or '--answers'."),
  );
  assert.throws(
    () =>
      readDecision(
        "answer",
        new Map([
          ["--option", "option_1"],
          ["--text", "yes"],
        ]),
        new Set(),
      ),
    refusal("Answer with one of '--text', '--option' or '--answers'."),
  );
  assert.throws(
    () => readDecision("answer", new Map([["--answers", "Lint"]]), new Set()),
    refusal(
      "Option '--answers' takes a JSON list with one list of answers per question.",
    ),
  );
});

void test("an option ID answers with its label and other words stay as given", () => {
  assert.deepEqual(
    resolveAnswer(single, { answer: "option_2", decision: "answer" }),
    { answer: "SQLite", decision: "answer" },
  );
  assert.deepEqual(
    resolveAnswer(single, { answer: "MySQL", decision: "answer" }),
    { answer: "MySQL", decision: "answer" },
  );
  assert.deepEqual(resolveAnswer(single, { decision: "deny" }), {
    decision: "deny",
  });
});

void test("answers name each question's labels with the one text they read as", () => {
  assert.deepEqual(
    resolveAnswer(batch, {
      answer: "",
      answers: [["option_2"], ["Lint", "e2e"]],
      decision: "answer",
    }),
    {
      answer: "Which store?\nSQLite\n\nWhich checks run?\nLint, e2e",
      answers: [["SQLite"], ["Lint", "e2e"]],
      decision: "answer",
    },
  );
  assert.throws(
    () =>
      resolveAnswer(batch, {
        answer: "",
        answers: [["option_9"], ["Lint"]],
        decision: "answer",
      }),
    refusal("Question 1 offers no option 'option_9'."),
  );
  assert.throws(
    () =>
      resolveAnswer(single, {
        answer: "",
        answers: [["yes"]],
        decision: "answer",
      }),
    refusal(
      "This request asks one question: answer with '--text' or '--option'.",
    ),
  );
});
