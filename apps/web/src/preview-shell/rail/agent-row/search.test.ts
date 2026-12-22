import { describe, expect, it } from "vitest";

import { searchHintOf } from "./search";

describe("searchHintOf", () => {
  it("prints the Command key on a Mac", () => {
    expect(searchHintOf(true)).toBe("⌘K");
  });

  it("prints Ctrl elsewhere", () => {
    expect(searchHintOf(false)).toBe("Ctrl K");
  });
});
