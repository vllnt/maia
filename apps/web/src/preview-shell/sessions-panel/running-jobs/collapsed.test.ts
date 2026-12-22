import { describe, expect, it } from "vitest";

import { collapsedIdsOf, toggledOf } from "./collapsed";

describe("collapsed groups", () => {
  it("folds ARCHIVED and SNOOZED alone while this browser stores nothing", () => {
    expect([...collapsedIdsOf("")]).toEqual(["archived", "snoozed"]);
  });

  it("folds an open group and opens a folded one, keeping the others", () => {
    const folded = toggledOf("", "done");
    expect([...collapsedIdsOf(folded)]).toEqual([
      "done",
      "archived",
      "snoozed",
    ]);
    const both = toggledOf(folded, "idle");
    expect([...collapsedIdsOf(both)]).toEqual([
      "done",
      "idle",
      "archived",
      "snoozed",
    ]);
    expect([...collapsedIdsOf(toggledOf(both, "done"))]).toEqual([
      "idle",
      "archived",
      "snoozed",
    ]);
  });

  it("opens ARCHIVED or SNOOZED on a press and folds it again on the next", () => {
    const opened = toggledOf("", "archived");
    expect([...collapsedIdsOf(opened)]).toEqual(["snoozed"]);
    expect([...collapsedIdsOf(toggledOf(opened, "archived"))]).toEqual([
      "archived",
      "snoozed",
    ]);
    expect([...collapsedIdsOf(toggledOf("", "snoozed"))]).toEqual(["archived"]);
  });
});
