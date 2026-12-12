import { UI_SPEC_CATALOG, uiSpecSchema } from "@maiaos/protocol";
import { describe, expect, it } from "vitest";

import { BOARD_SPEC } from "./testing/board";
import { LANE_TITLES, lineOf, textOf } from "./text";

describe("the text projection", () => {
  it("writes the board and its lanes as indented lines, in spec order", () => {
    expect(textOf(uiSpecSchema.parse(BOARD_SPEC))).toBe(
      [
        "Tasks board",
        "  Triage lane",
        "  Backlog lane",
        "  In progress lane",
        "  In review lane",
        "  Done lane",
        "  Cancelled lane",
      ].join("\n"),
    );
  });

  it("gives every catalog component and every lane a line", () => {
    const spec = uiSpecSchema.parse(BOARD_SPEC);
    const types = new Set(
      Object.values(spec.elements).map((element) => element.type),
    );
    expect([...types].sort()).toEqual(
      Object.keys(UI_SPEC_CATALOG.components).sort(),
    );
    expect(
      Object.values(spec.elements).every(
        (element) => lineOf(element).length > 0,
      ),
    ).toBe(true);
    expect(Object.keys(LANE_TITLES).sort()).toEqual(
      [...UI_SPEC_CATALOG.components.TaskLane.props.lane].sort(),
    );
  });
});
