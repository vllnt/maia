import { describe, expect, it } from "vitest";

import { SCREENS } from "./registry.js";

describe("the panel's screens", () => {
  it("start with the records screens, in navigation order", () => {
    expect(SCREENS.map(({ id }) => id).slice(0, 3)).toEqual([
      "agents",
      "routines",
      "interactions",
    ]);
  });

  it("hold one entry per id, each with a label", () => {
    const ids = SCREENS.map(({ id }) => id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(SCREENS.every(({ label }) => label.length > 0)).toBe(true);
  });
});
