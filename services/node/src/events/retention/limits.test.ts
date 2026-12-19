import { describe, expect, it } from "vitest";

import { retentionEnabled } from "./limits.js";

describe("the retention gate", () => {
  it("stays shut until the Node has an explicit retention opt-in", () => {
    // Pruning deletes history for good, so it waits for a setting the user
    // turns on; that setting replaces this gate.
    expect(retentionEnabled).toBe(false);
  });
});
