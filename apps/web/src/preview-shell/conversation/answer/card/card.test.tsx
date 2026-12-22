import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { AnswerOption } from "../../..";

import { AnswerCard } from "./card";

const ignore = () => {
  // The markup alone is under test: nothing happens on a press.
};

const OPTIONS: readonly AnswerOption[] = [
  { id: "a", label: "Retry for two minutes" },
  { hint: "Can run long", id: "b", label: "Keep trying" },
];

const markup = (recommended?: string) =>
  renderToStaticMarkup(
    <AnswerCard
      onAnswer={ignore}
      options={OPTIONS}
      question="How long should it retry?"
      recommended={recommended}
    />,
  );

describe("AnswerCard", () => {
  it("shows the question, each option as a numbered radio and a free-text row", () => {
    const html = markup();
    expect(html).toContain("Waiting for your answer");
    expect(html).toContain("How long should it retry?");
    expect(html.match(/type="radio"/gu)?.length).toBe(3);
    expect(html).toContain("Retry for two minutes");
    expect(html).toContain("Can run long");
    expect(html).toContain('placeholder="Something else…"');
  });

  it("names the free-text row's radio, apart from its text field", () => {
    const html = markup();
    expect(html).toMatch(
      /<input aria-label="Something else"[^>]*type="radio"/u,
    );
    expect(html).toContain('aria-label="Your own answer"');
  });

  it("lists the recommended option first and tags it", () => {
    const html = markup("b");
    expect(html.indexOf("Keep trying")).toBeLessThan(
      html.indexOf("Retry for two minutes"),
    );
    expect(html.match(/Recommended/gu)?.length).toBe(1);
    expect(markup()).not.toContain("Recommended");
  });

  it("keeps the send button off until there is an answer", () => {
    expect(markup()).toMatch(/<button[^>]*disabled=""[^>]*>Send answer/u);
  });

  it("lets the send button wrap under the hint in a narrow card", () => {
    const html = markup();
    expect(html).toMatch(
      /class="flex flex-wrap [^"]*"><span class="min-w-\[14rem\] flex-1 /u,
    );
    expect(html).toMatch(/class="ml-auto [^"]*"[^>]*>Send answer/u);
  });

  it("opens no dialog", () => {
    expect(markup()).not.toContain('role="dialog"');
  });
});
