import { describe, expect, it } from "vitest";

import { screens } from "./index.js";

describe("the sessions screens", () => {
  it("replace no screen of another area", () => {
    const foreign = screens.filter(({ id }) =>
      ["interactions", "routines"].includes(id),
    );
    expect(foreign.map(({ id }) => id)).toEqual([]);
  });
});
