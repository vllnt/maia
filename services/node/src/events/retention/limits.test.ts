import { describe, expect, it } from "vitest";

import { retentionEnabled } from "./limits.js";

describe("the retention gate", () => {
  it("stays shut until webhook lifecycle classification survives pruning", () => {
    // `session.ended` and `session.blocked` hooks look back at earlier start
    // events; turning the pruner on needs that lookback to cope with deleted rows.
    expect(retentionEnabled).toBe(false);
  });
});
