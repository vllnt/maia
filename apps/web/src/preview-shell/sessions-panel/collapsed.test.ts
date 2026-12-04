import { describe, expect, it } from "vitest";

import { collapsedIdsOf, toggledOf } from "./collapsed";

describe("collapsed groups", () => {
  it("folds no group while this browser stores nothing", () => {
    expect([...collapsedIdsOf("")]).toEqual([]);
  });

  it("folds an open group and opens a folded one, keeping the others", () => {
    const folded = toggledOf("", "done");
    expect([...collapsedIdsOf(folded)]).toEqual(["done"]);
    const both = toggledOf(folded, "idle");
    expect([...collapsedIdsOf(both)]).toEqual(["done", "idle"]);
    expect([...collapsedIdsOf(toggledOf(both, "done"))]).toEqual(["idle"]);
  });
});
