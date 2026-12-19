import { UI_SPEC_CATALOG, uiSpecSchema } from "@maiaos/protocol";
import { describe, expect, it } from "vitest";

import board from "./board.json" with { type: "json" };

describe("the Tasks board view", () => {
  it("is a UI spec the protocol decodes unchanged", () => {
    expect(uiSpecSchema.parse(board)).toEqual(board);
  });

  it("fills the page with one lane per catalog lane, in catalog order", () => {
    const decoded = uiSpecSchema.parse(board);
    const lanes = decoded.elements.board?.children.map(
      (key) => decoded.elements[key]?.props.lane,
    );
    expect(decoded.slot).toBe("navigation.page");
    expect(board.elements.board.query).toBe("board.task.list");
    expect(lanes).toEqual(UI_SPEC_CATALOG.components.TaskLane.props.lane);
  });
});
