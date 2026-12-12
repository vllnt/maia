import { UI_SPEC_CATALOG } from "@maiaos/protocol";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { registry, SpecView } from "./renderer";
import { readSpec } from "./spec";
import { BOARD_SPEC } from "./testing/board";

describe("the web projection", () => {
  it("has a React component for every catalog component", () => {
    expect(Object.keys(registry).sort()).toEqual(
      Object.keys(UI_SPEC_CATALOG.components).sort(),
    );
  });

  it("renders the board with its six lanes, titled, in spec order", () => {
    const read = readSpec(BOARD_SPEC);
    if (read._tag !== "Read") throw new Error(read.reason);
    const html = renderToStaticMarkup(<SpecView view={read.view} />);
    expect(html).toContain('aria-label="Tasks board"');
    expect(
      [...html.matchAll(/data-lane="([a-z-]+)"/gu)].map(([, lane]) => lane),
    ).toEqual([...UI_SPEC_CATALOG.components.TaskLane.props.lane]);
    expect(html).toContain(">In progress</h3>");
    expect(html).not.toContain("board.task");
  });
});
