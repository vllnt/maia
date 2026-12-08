import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { AskedQuestion } from "./questions";
import { QuestionsCard } from "./questions-card";

const ignore = () => {
  // The markup alone is under test: nothing happens on a press.
};

const QUESTIONS: readonly AskedQuestion[] = [
  {
    header: "Store",
    multiSelect: false,
    options: [
      {
        hint: "A server the team runs.",
        id: "option_1",
        label: "Postgres",
        recommended: true,
      },
      { id: "option_2", label: "SQLite" },
    ],
    question: "Which store?",
  },
  {
    multiSelect: true,
    options: [
      { id: "option_1", label: "Lint" },
      { id: "option_2", label: "Tests" },
    ],
    question: "Which checks run?",
  },
  { multiSelect: false, options: [], question: "Anything else?" },
];

describe("QuestionsCard", () => {
  it("shows each question with its header, options, descriptions, the recommended tag and own-words row", () => {
    const html = renderToStaticMarkup(
      <QuestionsCard onAnswers={ignore} questions={QUESTIONS} />,
    );
    expect(html).toContain("Waiting for your answers");
    expect(html).toContain("3 questions");
    expect(html.match(/<fieldset/gu)?.length).toBe(3);
    expect(html).toContain("Store");
    expect(html).toContain("A server the team runs.");
    expect(html.match(/>Recommended</gu)?.length).toBe(1);
    expect(html).toContain("Pick one or more");
    expect(html.match(/type="radio"/gu)?.length).toBe(4);
    expect(html.match(/type="checkbox"/gu)?.length).toBe(3);
    expect(html.match(/aria-label="Your own answer"/gu)?.length).toBe(3);
  });

  it("keeps Send answers off until every question has an answer", () => {
    const html = renderToStaticMarkup(
      <QuestionsCard onAnswers={ignore} questions={QUESTIONS} />,
    );
    expect(html).toMatch(
      /<button[^>]*disabled=""[^>]*>Send answers<\/button>/u,
    );
  });
});
