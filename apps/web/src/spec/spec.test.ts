import { describe, expect, it } from "vitest";

import { readSpec } from "./spec";
import { BOARD_SPEC, laneElement } from "./testing/board";

const withLane = (element: unknown) => ({
  ...BOARD_SPEC,
  elements: { ...BOARD_SPEC.elements, ["lane-done"]: element },
});

const lane = laneElement("done");

describe("reading an untrusted UI spec", () => {
  it("reads a whole board into its json-render view", () => {
    const read = readSpec(BOARD_SPEC);
    expect(read._tag).toBe("Read");
    if (read._tag !== "Read") return;
    expect(read.view.root).toBe("board");
    expect(read.view.elements.board).toEqual({
      children: BOARD_SPEC.elements.board.children,
      props: {},
      type: "TaskBoard",
    });
    expect(read.view.elements["lane-done"]).toEqual({
      children: [],
      props: { lane: "done" },
      type: "TaskLane",
    });
  });

  it.each([
    ["no object", "board"],
    ["no elements", { ...BOARD_SPEC, elements: undefined }],
    ["another catalog", { ...BOARD_SPEC, catalog: "maia.ui-spec.catalog/v0" }],
    ["an unknown slot", { ...BOARD_SPEC, slot: "nowhere" }],
    ["a slot the root cannot fill", { ...BOARD_SPEC, slot: "composer.chip" }],
    ["a root that is not defined", { ...BOARD_SPEC, root: "missing" }],
    ["an unknown component", withLane({ ...lane, type: "TaskCard" })],
    ["an unknown lane", withLane({ ...lane, props: { lane: "archived" } })],
    ["an extra prop", withLane({ ...lane, props: { lane: "done", x: 1 } })],
    ["an unknown action", withLane({ ...lane, actions: ["session.stop"] })],
    ["an extra field", withLane({ ...lane, html: "<b>x</b>" })],
    ["a lane shown twice", withLane({ ...lane, props: { lane: "triage" } })],
  ])("refuses a spec with %s and gives the reason", (_case, input) => {
    const read = readSpec(input);
    expect(read._tag).toBe("Refused");
    if (read._tag === "Refused") expect(read.reason.length).toBeGreaterThan(0);
  });
});
