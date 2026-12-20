import assert from "node:assert/strict";
import test from "node:test";

import { UI_SPEC_CATALOG, uiSpecSchema } from "@maiaos/protocol";

import board from "./board.json" with { type: "json" };

void test("the Tasks board view is a UI spec the protocol decodes unchanged", () => {
  assert.deepEqual(uiSpecSchema.parse(board), board);
});

void test("the Tasks board view fills the page with one lane per catalog lane, in catalog order", () => {
  const decoded = uiSpecSchema.parse(board);
  const lanes = decoded.elements.board?.children.map(
    (key) => decoded.elements[key]?.props.lane,
  );
  assert.equal(decoded.slot, "navigation.page");
  assert.equal(board.elements.board.query, "board.task.list");
  assert.deepEqual(lanes, UI_SPEC_CATALOG.components.TaskLane.props.lane);
});
