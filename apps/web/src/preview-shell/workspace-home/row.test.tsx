import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { Heading } from "./group-list";
import type { HomeRow } from "./list";
import { HomeRowItem } from "./row";

const ignore = () => {
  // The markup alone is under test: nothing happens on a press.
};

const ROW: HomeRow = {
  line: "",
  projectId: "pantry",
  projectName: "Pantry",
  session: {
    age: "1h",
    executor: "alpha",
    id: "sync",
    result: "",
    status: "done",
    statusLine: "",
    title: "Fix the sync retry",
    when: "1h ago",
  },
};

const row = (showChip: boolean, line = "", selected = false) =>
  renderToStaticMarkup(
    <HomeRowItem
      active={false}
      href="/s/sync"
      onFocus={ignore}
      onOpen={ignore}
      row={{ ...ROW, line }}
      selected={selected}
      showChip={showChip}
    />,
  );

describe("a Home row", () => {
  it("is a row whose link says it is selected, never an option holding a link", () => {
    // The list (`WindowedList`) draws the list item around the row.
    expect(row(false)).toMatch(/^<div /u);
    expect(row(false, "", true)).not.toContain('role="option"');
    expect(row(false, "", true)).not.toContain("aria-selected");
    expect(row(false, "", true)).toContain('aria-current="true"');
    expect(row(false)).not.toContain("aria-current");
  });

  it("names its Project only when the list holds more than one", () => {
    expect(row(true)).toContain(">Pantry</span>");
    expect(row(false)).not.toContain("Pantry");
  });

  it("leaves out the last line when the page read none, never a dash", () => {
    expect(row(true)).not.toContain("—");
    expect(row(false)).not.toContain('title=""');
    expect(row(false, "Merged #12")).toContain(">Merged #12</span>");
    // On a phone the empty cell leaves the title its whole line.
    expect(row(false)).toContain("max-md:order-4 max-md:hidden");
    expect(row(false, "Merged #12")).not.toContain(
      "max-md:order-4 max-md:hidden",
    );
  });
});

describe("Home's heading", () => {
  const heading = (more?: boolean) =>
    renderToStaticMarkup(
      <Heading
        {...(more === undefined ? {} : { more })}
        needsYou={0}
        onNew={ignore}
        total={1000}
      />,
    );

  it("says the Node holds more Sessions than the page read, never a capped number", () => {
    expect(heading(true)).toContain(">1000+</span>");
    expect(heading()).toContain(">1000</span>");
  });
});
