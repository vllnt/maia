import { UI_SPEC_CATALOG, uiSpecSchema } from "@maiaos/protocol";
import { describe, expect, it } from "vitest";

import { catalog, propsSchemaOf, zodOf } from "./catalog";
import { BOARD_SPEC, laneElement } from "./testing/board";

const { components } = UI_SPEC_CATALOG;

/** Whether the protocol decodes a board of one lane with these lane props. */
const protocolTakesLane = (props: unknown): boolean =>
  uiSpecSchema.safeParse({
    ...BOARD_SPEC,
    elements: {
      board: { ...BOARD_SPEC.elements.board, children: ["lane"] },
      lane: { ...laneElement("triage"), props },
    },
  }).success;

/** Whether the protocol decodes the board spec with the board's props replaced. */
const protocolTakesBoard = (props: unknown): boolean =>
  uiSpecSchema.safeParse({
    ...BOARD_SPEC,
    elements: {
      ...BOARD_SPEC.elements,
      board: { ...BOARD_SPEC.elements.board, props },
    },
  }).success;

const CANDIDATES: readonly unknown[] = [
  {},
  { lane: "triage" },
  { lane: "done" },
  { lane: "in-review" },
  { lane: "Triage" },
  { lane: "archived" },
  { lane: 1 },
  { colour: "red", lane: "done" },
  { colour: "red" },
  undefined,
  [],
  "triage",
];

describe("the web catalog generated from the protocol catalog", () => {
  it("names exactly the protocol's components", () => {
    expect([...catalog.componentNames].sort()).toEqual(
      Object.keys(components).sort(),
    );
  });

  it("generates Zod props that take exactly what the protocol decodes", () => {
    const lane = zodOf(propsSchemaOf(components.TaskLane.props));
    const board = zodOf(propsSchemaOf(components.TaskBoard.props));
    expect(CANDIDATES.map((props) => lane.safeParse(props).success)).toEqual(
      CANDIDATES.map(protocolTakesLane),
    );
    expect(CANDIDATES.map((props) => board.safeParse(props).success)).toEqual(
      CANDIDATES.map(protocolTakesBoard),
    );
    expect(
      components.TaskLane.props.lane.every(
        (value) => lane.safeParse({ lane: value }).success,
      ),
    ).toBe(true);
  });
});
