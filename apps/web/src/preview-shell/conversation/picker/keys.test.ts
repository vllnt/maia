import { describe, expect, it } from "vitest";

import { panelLayoutOf, panelRowsOf } from "./columns";
import {
  type PanelCursor,
  panelKeyOf,
  type PanelPress,
  type PanelRows,
} from "./keys";
import { type PickerSection, pickerSections } from "./rules";

const press = (key: string, fields: Partial<PanelPress> = {}): PanelPress => ({
  altKey: false,
  code: "",
  ctrlKey: false,
  key,
  metaKey: false,
  shiftKey: false,
  ...fields,
});

/** Three harnesses (the second off), four models, three efforts with Medium checked. */
const ROWS: PanelRows = {
  effort: { checked: 1, enabled: [true, true, true] },
  harness: { checked: 0, enabled: [true, false, true] },
  model: { checked: 1, enabled: [true, true, false, true] },
};

const at = (column: PanelCursor["column"], index: number): PanelCursor => ({
  column,
  index,
});

const keyOf = (
  pressed: PanelPress,
  cursor: PanelCursor = at("model", 1),
  inText = false,
) => panelKeyOf({ cursor, inText, press: pressed, rows: ROWS });

describe("the picker panel's keys", () => {
  it("picks the Nth model with Mod and its digit, from anywhere in the panel", () => {
    expect(
      keyOf(press("1", { code: "Digit1", metaKey: true }), at("effort", 0)),
    ).toEqual({
      cursor: at("model", 0),
      kind: "pick",
    });
    expect(keyOf(press("4", { code: "Digit4", ctrlKey: true }))).toEqual({
      cursor: at("model", 3),
      kind: "pick",
    });
    // The person cannot pick the third model, and there is no ninth.
    expect(
      keyOf(press("3", { code: "Digit3", metaKey: true })),
    ).toBeUndefined();
    expect(
      keyOf(press("9", { code: "Digit9", metaKey: true })),
    ).toBeUndefined();
    expect(keyOf(press("1", { code: "Digit1" }))).toBeUndefined();
  });

  it("moves to the model or effort column with Alt M or Alt E, at its checked row", () => {
    expect(
      keyOf(press("µ", { altKey: true, code: "KeyM" }), at("effort", 2)),
    ).toEqual({
      cursor: at("model", 1),
      kind: "move",
    });
    expect(keyOf(press("´", { altKey: true, code: "KeyE" }))).toEqual({
      cursor: at("effort", 1),
      kind: "move",
    });
  });

  it("closes on Escape, wherever the focus is", () => {
    expect(keyOf(press("Escape"))).toEqual({ kind: "close" });
    expect(keyOf(press("Escape"), at("harness", 0), true)).toEqual({
      kind: "close",
    });
  });

  it("walks a column with the arrows, skipping rows that cannot be picked and wrapping round", () => {
    expect(keyOf(press("ArrowDown"))).toEqual({
      cursor: at("model", 3),
      kind: "move",
    });
    expect(keyOf(press("ArrowDown"), at("model", 3))).toEqual({
      cursor: at("model", 0),
      kind: "move",
    });
    expect(keyOf(press("ArrowUp"), at("model", 0))).toEqual({
      cursor: at("model", 3),
      kind: "move",
    });
    expect(keyOf(press("ArrowDown"), at("harness", 0))).toEqual({
      cursor: at("harness", 2),
      kind: "move",
    });
    expect(keyOf(press("End"))).toEqual({
      cursor: at("model", 3),
      kind: "move",
    });
    expect(keyOf(press("Home"), at("model", 3))).toEqual({
      cursor: at("model", 0),
      kind: "move",
    });
  });

  it("moves between columns with Left and Right, but leaves them to the search field's text", () => {
    expect(keyOf(press("ArrowRight"))).toEqual({
      cursor: at("effort", 1),
      kind: "move",
    });
    expect(keyOf(press("ArrowLeft"))).toEqual({
      cursor: at("harness", 0),
      kind: "move",
    });
    expect(keyOf(press("ArrowRight"), at("effort", 0))).toBeUndefined();
    expect(keyOf(press("ArrowRight"), at("model", 1), true)).toBeUndefined();
    expect(keyOf(press("Home"), at("model", 3), true)).toBeUndefined();
    // Down still walks the list from the search field.
    expect(keyOf(press("ArrowDown"), at("model", 1), true)).toEqual({
      cursor: at("model", 3),
      kind: "move",
    });
  });

  it("picks the row under the cursor with Enter, or Space outside the search field", () => {
    expect(keyOf(press("Enter"), at("effort", 2))).toEqual({
      cursor: at("effort", 2),
      kind: "pick",
    });
    expect(keyOf(press(" "), at("harness", 2))).toEqual({
      cursor: at("harness", 2),
      kind: "pick",
    });
    expect(keyOf(press(" "), at("model", 1), true)).toBeUndefined();
    expect(keyOf(press("Enter"), at("model", 2))).toBeUndefined();
    expect(keyOf(press("Tab"))).toBeUndefined();
  });
});

const OFFER = {
  executors: [
    {
      efforts: ["low", "high"],
      glyph: "alpha" as const,
      id: "one",
      label: "One",
      modelFacts: new Map([["m-a", { name: "Model A 2" }]]),
      models: ["m-a", "m-b"],
      permissions: ["plan"],
    },
    {
      efforts: [],
      glyph: "beta" as const,
      id: "two",
      label: "Two",
      models: ["m-c"],
    },
  ],
};

const labels = (sections: readonly PickerSection[], query = "") => {
  const { columns, footer } = panelLayoutOf(sections, query);
  return {
    effort: columns.effort.rows.map(({ item }) => item.label),
    footer: footer.map(({ id }) => id),
    harness: columns.harness.rows.map(
      ({ act, item }) => `${act}:${item.label}`,
    ),
    model: columns.model.rows.map(({ act, item }) => `${act}:${item.label}`),
  };
};

describe("the picker panel's columns", () => {
  it("lays a new Session's harnesses, models and efforts in columns and the rest in the footer", () => {
    const sections = pickerSections({
      choice: { executor: "one", model: "m-a" },
      options: OFFER,
      phase: "new",
    });
    expect(labels(sections)).toEqual({
      effort: ["Low", "High"],
      footer: ["permission", "tools"],
      harness: ["change:One", "change:Two"],
      model: ["change:Model A 2", "change:m-b"],
    });
    expect(labels(sections, "model a").model).toEqual(["change:Model A 2"]);
    expect(labels(sections, "M-B").model).toEqual(["change:m-b"]);
    expect(panelRowsOf(panelLayoutOf(sections, "")).model).toEqual({
      checked: 0,
      enabled: [true, true],
    });
  });

  it("offers a started Session's other harnesses and models as new Sessions", () => {
    const sections = pickerSections({
      choice: { executor: "one", model: "m-a" },
      options: OFFER,
      phase: "started",
    });
    const layout = labels(sections);
    expect(layout.harness).toEqual(["change:One", "switch:Two"]);
    expect(layout.model).toEqual(["change:Model A 2", "switch:m-b"]);
    const readOnly = panelLayoutOf(sections, "", false);
    expect(readOnly.columns.harness.rows.map(({ act }) => act)).toEqual([
      "change",
    ]);
    expect(readOnly.columns.model.rows.map(({ act }) => act)).toEqual([
      "change",
    ]);
    expect(layout.footer).toEqual([]);
    expect(panelRowsOf(panelLayoutOf(sections, "")).harness).toEqual({
      checked: 0,
      enabled: [false, true],
    });
  });
});
