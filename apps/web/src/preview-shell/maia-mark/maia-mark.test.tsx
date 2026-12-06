import { readFileSync } from "node:fs";

import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { MARK, MARK_16 } from "./data";

import { MaiaMark } from ".";

const ICON = readFileSync(
  new URL("../../../app/icon.svg", import.meta.url),
  "utf8",
);

describe("MaiaMark", () => {
  it("draws the hand-snapped 16-pixel mark under 24 px", () => {
    const markup = renderToStaticMarkup(<MaiaMark size={16} />);
    expect(markup).toContain(`viewBox="${MARK_16.viewBox}"`);
    expect(markup).toContain('width="16"');
    expect(markup).toContain('height="16"');
    expect(markup).toContain('shape-rendering="crispEdges"');
    expect(markup.match(/<path /gu)).toHaveLength(MARK_16.inks.length);
  });

  it("draws the full mark from 24 px up, its height kept to the drawing", () => {
    const markup = renderToStaticMarkup(<MaiaMark size={48} />);
    expect(markup).toContain(`viewBox="${MARK.viewBox}"`);
    expect(markup).toContain('width="48"');
    expect(markup).toContain('height="26"');
    expect(markup).not.toContain("shape-rendering");
  });

  it("keeps the legs at half ink in the text colour", () => {
    const markup = renderToStaticMarkup(<MaiaMark size={48} />);
    expect(markup).toContain('fill="currentColor"');
    expect(markup).toContain('fill-opacity="0.5"');
    expect(markup).not.toMatch(/#[0-9a-f]{3,6}/iu);
  });

  it("hides itself beside its name and announces the label it is given", () => {
    const hidden = renderToStaticMarkup(<MaiaMark size={16} />);
    expect(hidden).toContain('aria-hidden="true"');
    expect(hidden).toContain('focusable="false"');
    expect(hidden).not.toContain("role=");
    const named = renderToStaticMarkup(<MaiaMark label="Maia" size={16} />);
    expect(named).toContain('role="img"');
    expect(named).toContain('aria-label="Maia"');
  });

  it("has no title or id, so a page can draw it twice", () => {
    const markup = renderToStaticMarkup(<MaiaMark label="Maia" size={48} />);
    expect(markup).not.toContain("<title");
    expect(markup).not.toContain(" id=");
  });
});

describe("the favicon", () => {
  it("is the mark on a tile with corners at 3/16, inverted in a dark scheme, with no raster", () => {
    expect(ICON).toContain('viewBox="0 0 460 460"');
    expect(ICON).toContain('rx="86.25"');
    expect(ICON).toContain("prefers-color-scheme:dark");
    expect(ICON.match(/<path class="ink"/gu)).toHaveLength(MARK.inks.length);
    expect(ICON).not.toMatch(/<image|data:|href=/u);
  });
});
