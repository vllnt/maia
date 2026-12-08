import { createRef } from "react";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";

import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { scrollTopAt, WindowedList } from "./windowed-list";

const ROWS = Array.from({ length: 1000 }, (_, index) => `row-${String(index)}`);

const markupOf = (keep?: string) =>
  renderToStaticMarkup(
    <WindowedList
      estimate={40}
      items={ROWS}
      {...(keep === undefined ? {} : { keep })}
      keyOf={(row) => row}
      renderItem={(row) => <p>{row}</p>}
      scroller={createRef<HTMLElement>()}
    />,
  );

const rowsIn = (markup: string) => markup.match(/<p>row-\d+<\/p>/gu) ?? [];

/** A first screen of 900 px holds 23 rows of 40 px, with 8 more past each edge: far fewer than 1,000. */
const WINDOW = 40;

describe("WindowedList", () => {
  it("renders the rows near the viewport, not the whole list", () => {
    const rows = rowsIn(markupOf());
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.length).toBeLessThan(WINDOW);
  });

  it("sizes its box for every row, so the scroller spans the whole list", () => {
    expect(markupOf()).toContain("height:40000px");
  });

  it("renders every row of a short list", () => {
    const markup = renderToStaticMarkup(
      <WindowedList
        estimate={40}
        items={ROWS.slice(0, 50)}
        keyOf={(row) => row}
        renderItem={(row) => <p>{row}</p>}
      />,
    );
    expect(rowsIn(markup)).toHaveLength(50);
  });

  it("opens a list that starts from its end at its last rows", () => {
    const markup = renderToStaticMarkup(
      <WindowedList
        estimate={40}
        fromEnd
        items={ROWS}
        keyOf={(row) => row}
        renderItem={(row) => <p>{row}</p>}
      />,
    );
    expect(markup).toContain("<p>row-999</p>");
    expect(markup).not.toContain("<p>row-0</p>");
    expect(rowsIn(markup).length).toBeLessThan(WINDOW);
  });

  it("tells assistive technology each list item's place among every row, not among the rows in the DOM", () => {
    const markup = renderToStaticMarkup(
      <WindowedList
        as="ul"
        estimate={40}
        items={ROWS}
        keyOf={(row) => row}
        renderItem={(row) => <p>{row}</p>}
      />,
    );
    expect(markup).toContain('<li aria-posinset="1" aria-setsize="1000"');
    expect(markup).toContain('aria-posinset="2" aria-setsize="1000"');
    expect(markupOf()).not.toContain("aria-setsize");
  });

  it("keeps the row it is asked to keep, wherever it sits", () => {
    const markup = markupOf("row-900");
    expect(markup).toContain("<p>row-900</p>");
    expect(rowsIn(markup).length).toBeLessThan(WINDOW + 1);
  });
});

/** A scroller 5,000 px tall with 800 px in view, in either direction. */
const scrollerRunning = (flexDirection: "column" | "column-reverse") => {
  vi.stubGlobal("getComputedStyle", () => ({ flexDirection }));
  return Object.assign(Object.create(null) as HTMLElement, {
    clientHeight: 800,
    scrollHeight: 5000,
  });
};

describe("scrollTopAt", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("stops a list that opens at its end at the scroller's end, which WebKit overshoots", () => {
    expect(
      scrollTopAt(Number.MAX_SAFE_INTEGER, scrollerRunning("column")),
    ).toBe(4200);
    // A reversed scroller's end sits at 0, the rows above it below 0.
    expect(
      scrollTopAt(Number.MAX_SAFE_INTEGER, scrollerRunning("column-reverse")),
    ).toBe(0);
  });

  it("scrolls to an offset within reach as asked, in either direction", () => {
    expect(scrollTopAt(1000, scrollerRunning("column"))).toBe(1000);
    expect(scrollTopAt(1000, scrollerRunning("column-reverse"))).toBe(-3200);
  });
});

/** The web app's folders of source a page can import. */
const WEB = join(import.meta.dirname, "..", "..");
const ROOTS = ["app", "src"];
const SOURCE = /\.(?:ts|tsx)$/u;
const VIRTUALIZER = /from\s+["']@tanstack\/(?:react-virtual|virtual-core)["']/u;

/** Every source file of the web app that imports the virtualizer, relative to the app. */
const importersOfVirtualizer = () =>
  ROOTS.flatMap((root) =>
    readdirSync(join(WEB, root), { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile() && SOURCE.test(entry.name))
      .map((entry) => join(entry.parentPath, entry.name)),
  )
    .filter((path) => VIRTUALIZER.test(readFileSync(path, "utf8")))
    .map((path) => relative(WEB, path).split(sep).join("/"));

describe("the one wrapper of the virtualizer", () => {
  it("is the only file that imports it: every other long list renders through WindowedList", () => {
    expect(importersOfVirtualizer()).toEqual([
      "src/windowed-list/windowed-list.tsx",
    ]);
  });
});
