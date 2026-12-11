import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { ListGroupHeading, ListRowBody, listRowClass } from "./index";

describe("the list row", () => {
  it("takes one line's height alone, and the two-line height with a subtitle", () => {
    expect(listRowClass()).toContain("h-[var(--shell-row-h)]");
    expect(listRowClass({ twoLines: true })).toContain(
      "h-[var(--shell-thread-row-h)]",
    );
    expect(listRowClass({ selected: true })).toContain(
      "bg-[oklch(var(--shell-rail-row-active))]",
    );
    expect(listRowClass()).toContain("focus-visible:ring-2");
    expect(listRowClass({ pressable: false })).not.toMatch(
      /hover:|focus-visible:/u,
    );
  });

  it("renders its slots in order, inline elements alone, so it sits in a link or a button", () => {
    const markup = renderToStaticMarkup(
      <button className={listRowClass({ twoLines: true })} type="button">
        <ListRowBody
          end="@end"
          icon="@icon"
          lead="@lead"
          marks="@marks"
          status="@status"
          subtitle="@subtitle"
          time="@1h"
          title="@Title"
          titleText="Title in full"
        />
      </button>,
    );
    expect(markup).not.toMatch(/<(?:div|p)\b/u);
    const order = [
      "@status",
      "@icon",
      "@lead",
      "@Title",
      "@marks",
      "@subtitle",
      "@1h",
      "@end",
    ].map((text) => markup.indexOf(text));
    expect(order).not.toContain(-1);
    expect(order).toEqual(order.toSorted((a, b) => a - b));
    expect(markup).toContain('title="Title in full"');
    expect(markup).toContain("tabular-nums");
  });

  it("sets an unread title in the semibold weight, and every other title in medium", () => {
    expect(renderToStaticMarkup(<ListRowBody strong title="New" />)).toContain(
      "font-[var(--shell-fw-semibold)]",
    );
    const plain = renderToStaticMarkup(<ListRowBody title="Read" />);
    expect(plain).toContain("font-[var(--shell-fw-medium)]");
    expect(plain).not.toContain("font-[var(--shell-fw-semibold)]");
  });

  it("leaves out the slots a row does not fill", () => {
    const markup = renderToStaticMarkup(<ListRowBody title="Only" />);
    expect(markup.match(/<span/gu)).toHaveLength(3);
  });
});

describe("the group heading", () => {
  it("names the group and its count, and folds with a chevron button that fills nothing on hover", () => {
    const markup = renderToStaticMarkup(
      <ListGroupHeading
        count={20}
        label="Archived"
        toggle={{ collapsed: true, onToggle: vi.fn() }}
      />,
    );
    expect(markup).toContain("<h3");
    expect(markup).toContain('aria-expanded="false"');
    expect(markup).toContain("Archived");
    expect(markup).toContain(">20<");
    expect(markup).not.toContain("hover:bg-");
  });

  it("is a plain heading without a toggle", () => {
    const markup = renderToStaticMarkup(
      <ListGroupHeading count={3} label="Ready" />,
    );
    expect(markup).not.toContain("<button");
  });
});
