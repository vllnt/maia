import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { Principal } from "../people";

import { HereNowStrip } from "./strip";

const person = (id: string, initials: string): Principal => ({
  id,
  initials,
  kind: "person",
  name: `Person ${initials}`,
  presence: "here",
});

const FIVE: readonly Principal[] = [
  person("a", "AA"),
  person("b", "BB"),
  person("c", "CC"),
  person("d", "DD"),
  person("e", "EE"),
];

const html = (principals: readonly Principal[], max?: number) =>
  renderToStaticMarkup(
    max === undefined ? (
      <HereNowStrip principals={principals} />
    ) : (
      <HereNowStrip max={max} principals={principals} />
    ),
  );

const facesIn = (markup: string) => markup.match(/role="img"/gu)?.length ?? 0;

describe("HereNowStrip faces", () => {
  it("shows at most three faces and counts the rest as +N", () => {
    const markup = html(FIVE);
    expect(facesIn(markup)).toBe(3);
    expect(markup).toContain("+2");
  });

  it("shows no +N when everyone fits", () => {
    const markup = html(FIVE.slice(0, 3));
    expect(facesIn(markup)).toBe(3);
    expect(markup).not.toContain("+");
  });

  it("sets each face at 20 px with a 6 px overlap and a canvas ring", () => {
    const markup = html(FIVE);
    expect(markup).toContain("h-5 w-5");
    expect(markup).not.toContain("h-6 w-6");
    expect(markup).toContain("-ml-1.5");
    expect(markup).not.toContain("-ml-2");
    expect(markup).toContain("ring-2");
  });

  it("never lets flex shrink the stack, a face or the +N", () => {
    const markup = html(FIVE);
    expect(markup).toContain('class="flex shrink-0 items-center"');
    expect(markup).toMatch(/<button[^>]*shrink-0/u);
    expect(markup).toMatch(/ml-1 inline-flex h-5 min-w-5 shrink-0/u);
  });

  it("sets the +N apart from the last face, so no face covers its plus sign and it covers no glyph", () => {
    // Overlapping it put the +N beneath the faces (they are `relative`) or on top of the Agent's ◆.
    expect(html(FIVE)).not.toMatch(/-ml-1\.5 inline-flex h-5 min-w-5/u);
  });

  it("lets a caller ask for another count", () => {
    expect(facesIn(html(FIVE, 2))).toBe(2);
  });

  it("shows nothing when no one else is here", () => {
    expect(html([])).toBe("");
  });
});
