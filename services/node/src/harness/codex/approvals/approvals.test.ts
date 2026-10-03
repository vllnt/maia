import { describe, expect, it } from "vitest";

import { codexQuestionAsk, codexQuestionResult } from "./approvals.js";

const base = {
  executor: "codex-cli",
  sessionId: "session_01",
  turnId: "turn_01",
  workspaceId: "workspace_01",
} as const;
const ids = { itemId: "call_1", startedAtMs: 1, threadId: "t", turnId: "n" };
const question = { header: "H", id: "q", question: "Q?" };

describe("Codex worker questions", () => {
  it("declines what no person could answer: secret or batched questions", () => {
    expect(
      codexQuestionAsk(
        { ...ids, questions: [question, { ...question, id: "q2" }] },
        base,
      ),
    ).toBeUndefined();
    expect(
      codexQuestionAsk(
        { ...ids, questions: [{ ...question, isSecret: true }] },
        base,
      ),
    ).toBeUndefined();
    expect(codexQuestionAsk({ ...ids }, base)).toBeUndefined();
  });

  it("answers the app-server with a person's reply and nothing else", () => {
    const parameters = { questions: [question] };
    expect(
      codexQuestionResult(parameters, { answer: "yes", decision: "answer" }),
    ).toEqual({ answers: { q: { answers: ["yes"] } } });
    expect(
      codexQuestionResult(parameters, { decision: "deny", reason: "no" }),
    ).toEqual({ answers: {} });
    expect(codexQuestionResult(parameters)).toEqual({ answers: {} });
  });
});
