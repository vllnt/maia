import { describe, expect, it } from "vitest";

import { screens } from "./index.js";

describe("the Inbox screens", () => {
  it("add one screen, inbox, and replace none of another area", () => {
    expect(screens.map(({ id, label }) => [id, label])).toEqual([
      ["inbox", "Inbox"],
    ]);
  });
});
