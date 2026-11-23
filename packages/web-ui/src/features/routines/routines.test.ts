import { describe, expect, it } from "vitest";

import { screens } from "./index.js";

describe("the routines screens", () => {
  it("replace no screen of another area", () => {
    const foreign = screens.filter(({ id }) =>
      ["agents", "interactions"].includes(id),
    );
    expect(foreign.map(({ id }) => id)).toEqual([]);
  });

  it("take over the Routines list and add runs, create and import", () => {
    expect(screens.map(({ id, label }) => [id, label])).toEqual([
      ["routines", "Routines"],
      ["routine-runs", "Runs"],
      ["routine-new", "New routine"],
      ["import-routines", "Import"],
    ]);
  });
});
