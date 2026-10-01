import assert from "node:assert/strict";
import test from "node:test";

import { describeUsage } from "./format.js";

const at = "2026-10-01T03:06:09.825Z";

void test("usage lines name windows by their span, not their slot", () => {
  assert.equal(
    describeUsage({
      account: { plan: "max" },
      checkedAt: at,
      windows: [
        {
          id: "five_hour",
          kind: "session",
          resetsAt: "2026-10-01T07:29:59.724Z",
          usedPercent: 35,
        },
        { id: "seven_day", kind: "weekly", usedPercent: 68 },
        { id: "seven_day_fable", kind: "weekly", usedPercent: 7 },
      ],
    }),
    "max, 5h 35% resets 2026-10-01T07:29Z, week 68%, week fable 7%",
  );
  assert.equal(
    describeUsage({
      checkedAt: at,
      resetCredits: { availableCount: 1 },
      windows: [{ id: "primary", kind: "weekly", usedPercent: 81.4 }],
    }),
    "week 81%, 1 reset credit",
  );
  assert.equal(
    describeUsage({
      checkedAt: at,
      unavailable: {
        message: "Usage has not been read yet.",
        reason: "probe_failed",
      },
      windows: [],
    }),
    "usage unavailable: Usage has not been read yet.",
  );
});
