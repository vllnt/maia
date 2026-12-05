import { describe, expect, it } from "vitest";

import { collapsedIdsOf, toggledOf } from "./collapsed";

describe("collapsed groups", () => {
  it("folds ARCHIVED alone while this browser stores nothing", () => {
    expect([...collapsedIdsOf("")]).toEqual(["archived"]);
  });

  it("folds an open group and opens a folded one, keeping the others", () => {
    const folded = toggledOf("", "done");
    expect([...collapsedIdsOf(folded)]).toEqual(["done", "archived"]);
    const both = toggledOf(folded, "idle");
    expect([...collapsedIdsOf(both)]).toEqual(["done", "idle", "archived"]);
    expect([...collapsedIdsOf(toggledOf(both, "done"))]).toEqual([
      "idle",
      "archived",
    ]);
  });

  it("opens ARCHIVED on a press and folds it again on the next", () => {
    const opened = toggledOf("", "archived");
    expect([...collapsedIdsOf(opened)]).toEqual([]);
    expect([...collapsedIdsOf(toggledOf(opened, "archived"))]).toEqual([
      "archived",
    ]);
  });
});
