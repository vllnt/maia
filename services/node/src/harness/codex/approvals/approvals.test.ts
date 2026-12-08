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
const second = {
  header: "Checks",
  id: "q2",
  options: [
    { description: "Static rules.", label: "Lint" },
    { description: "Unit and e2e.", label: "Tests" },
  ],
  question: "Which checks run?",
};

describe("Codex worker questions", () => {
  it("declines what no person could answer: a secret question or more than four", () => {
    expect(
      codexQuestionAsk(
        { ...ids, questions: [{ ...question, isSecret: true }, second] },
        base,
      ),
    ).toBeUndefined();
    expect(
      codexQuestionAsk(
        {
          ...ids,
          questions: Array.from({ length: 5 }, (_, index) => ({
            ...question,
            id: `q${String(index)}`,
          })),
        },
        base,
      ),
    ).toBeUndefined();
    expect(codexQuestionAsk({ ...ids }, base)).toBeUndefined();
  });

  it("drops an empty header, as it drops an empty description", () => {
    expect(
      codexQuestionAsk(
        { ...ids, questions: [{ ...question, header: "" }] },
        base,
      ),
    ).toMatchObject({ questions: [{ question: "Q?" }], summary: "Q?" });
    expect(
      codexQuestionAsk(
        { ...ids, questions: [{ ...question, header: "" }] },
        base,
      )?.questions?.[0],
    ).not.toHaveProperty("header");
  });

  it("asks a batch of up to four questions with their options' descriptions (TP-11)", () => {
    expect(
      codexQuestionAsk({ ...ids, questions: [question, second] }, base),
    ).toEqual({
      ...base,
      forSessionOffered: false,
      kind: "question",
      questions: [
        { header: "H", question: "Q?" },
        {
          header: "Checks",
          options: [
            {
              description: "Static rules.",
              label: "Lint",
              optionId: "option_1",
            },
            {
              description: "Unit and e2e.",
              label: "Tests",
              optionId: "option_2",
            },
          ],
          question: "Which checks run?",
        },
      ],
      summary: "H\nQ?\n\nChecks\nWhich checks run?",
    });
  });

  it("shows the option Codex recommends first and marked, and answers with the label a person picked", () => {
    const asked = {
      ...second,
      options: [
        { description: "Static rules.", label: "Lint" },
        { description: "Unit and e2e.", label: "Tests (Recommended)" },
      ],
    };
    expect(
      codexQuestionAsk({ ...ids, questions: [asked] }, base)?.questions?.[0]
        ?.options,
    ).toEqual([
      {
        description: "Unit and e2e.",
        label: "Tests",
        optionId: "option_1",
        recommended: true,
      },
      { description: "Static rules.", label: "Lint", optionId: "option_2" },
    ]);
    expect(
      codexQuestionResult(
        { questions: [asked] },
        { answer: "Tests", answers: [["Tests"]], decision: "answer" },
      ),
    ).toEqual({ answers: { q2: { answers: ["Tests"] } } });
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

  it("answers each question of a batch by its id", () => {
    expect(
      codexQuestionResult(
        { questions: [question, second] },
        {
          answer: "Q? yes\nWhich checks run? Lint, Tests",
          answers: [["yes"], ["Lint", "Tests"]],
          decision: "answer",
        },
      ),
    ).toEqual({
      answers: {
        q: { answers: ["yes"] },
        q2: { answers: ["Lint", "Tests"] },
      },
    });
  });
});
