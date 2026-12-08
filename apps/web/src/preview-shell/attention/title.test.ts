import { describe, expect, it } from "vitest";

import { titleWithCount } from "./title";

describe("the tab title's count", () => {
  it("puts the count in front of the title, replaces an old one, and drops it at zero", () => {
    expect(titleWithCount("Maia", 3)).toBe("(3) Maia");
    expect(titleWithCount("(3) Maia", 1)).toBe("(1) Maia");
    expect(titleWithCount("(2) Inbox · Maia", 0)).toBe("Inbox · Maia");
    expect(titleWithCount("Maia", 0)).toBe("Maia");
  });
});
