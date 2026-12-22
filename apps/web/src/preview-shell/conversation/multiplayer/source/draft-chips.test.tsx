import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { SAMPLE_DIRECTORY } from "../../../testing/directory";
import { PREVIEW_DATA } from "../../../testing/workspace";

import { DraftChips } from "./draft-chips";
import { mentionSourceOf } from "./source";

const SOURCE = mentionSourceOf(PREVIEW_DATA, "pantry", SAMPLE_DIRECTORY);

const html = (draft: string) =>
  SOURCE === undefined
    ? ""
    : renderToStaticMarkup(<DraftChips draft={draft} source={SOURCE} />);

describe("DraftChips", () => {
  it("shows nothing for a draft without a mention", () => {
    expect(html("")).toBe("");
    expect(html("Plain words")).toBe("");
  });

  it("shows a chip for each mention the draft names", () => {
    const markup = html("@Sam Okafor and ~Pantry");
    expect(markup).toContain('aria-label="Mentioned in this message"');
    expect(markup).toContain("Sam Okafor");
    expect(markup).toContain("Pantry");
    expect(markup.match(/<li/gu)).toHaveLength(2);
  });

  it("never turns something the person may not see into a chip", () => {
    expect(html("~Payroll")).toBe("");
  });
});
