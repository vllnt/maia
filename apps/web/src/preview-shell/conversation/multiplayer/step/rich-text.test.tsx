import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { SAMPLE_DIRECTORY } from "../../../testing/directory";
import { PREVIEW_DATA } from "../../../testing/workspace";
import { mentionSourceOf } from "../source";

import { RichText } from "./rich-text";

const SOURCE = mentionSourceOf(PREVIEW_DATA, "pantry", SAMPLE_DIRECTORY);

const html = (text: string) =>
  renderToStaticMarkup(
    <p>
      <RichText source={SOURCE} text={text} />
    </p>,
  );

describe("RichText", () => {
  it("leaves the text plain without a source", () => {
    expect(
      renderToStaticMarkup(
        <p>
          <RichText text="Ask @Sam Okafor" />
        </p>,
      ),
    ).toBe("<p>Ask @Sam Okafor</p>");
  });

  it("turns a mention of something the viewer sees into a link", () => {
    const markup = html("Ask @Sam Okafor to look.");
    expect(markup).toContain('aria-label="Person: Sam Okafor"');
    expect(markup).toContain("<a ");
    expect(markup).not.toContain("@Sam Okafor");
  });

  it("reads Restricted, with no link, for a Project the viewer cannot see", () => {
    const markup = html("The check moved to ~Payroll today.");
    expect(markup).toContain("Restricted");
    expect(markup).not.toContain("Payroll");
    expect(markup).not.toContain("<a ");
  });

  it("keeps the text around a mention", () => {
    const markup = html("Ask @Sam Okafor to look.");
    expect(markup).toContain("Ask ");
    expect(markup).toContain(" to look.");
  });
});
