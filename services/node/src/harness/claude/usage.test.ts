import { describe, expect, it } from "vitest";

import { claudeUsageFromResponse } from "./usage.js";

const at = "2026-09-30T12:00:00.000Z";

describe("claudeUsageFromResponse", () => {
  it("maps plan windows and model-scoped weeklies", () => {
    const usage = claudeUsageFromResponse(
      JSON.parse(`{
        "rate_limits": {
          "five_hour": { "resets_at": "2026-09-30T15:00:00Z", "utilization": 42.25 },
          "model_scoped": [
            { "display_name": "Fable 5.1", "resets_at": "2026-10-05T00:00:00Z", "utilization": 7 },
            { "display_name": "Fable 5.1", "utilization": 9 }
          ],
          "seven_day": { "resets_at": "2026-10-05T00:00:00Z", "utilization": 12 },
          "seven_day_opus": null,
          "seven_day_sonnet": { "resets_at": null, "utilization": null }
        },
        "rate_limits_available": true,
        "session": { "total_cost_usd": 0 },
        "subscription_type": "max"
      }`),
      at,
    );
    expect(usage).toEqual({
      account: { plan: "max" },
      checkedAt: at,
      windows: [
        {
          id: "five_hour",
          kind: "session",
          resetsAt: "2026-09-30T15:00:00.000Z",
          usedPercent: 42.3,
          windowMinutes: 300,
        },
        {
          id: "seven_day",
          kind: "weekly",
          resetsAt: "2026-10-05T00:00:00.000Z",
          usedPercent: 12,
          windowMinutes: 10_080,
        },
        {
          id: "seven_day_fable_5_1",
          kind: "weekly",
          resetsAt: "2026-10-05T00:00:00.000Z",
          usedPercent: 7,
          windowMinutes: 10_080,
        },
      ],
    });
  });

  it("reports accounts without plan limits as unsupported", () => {
    expect(
      claudeUsageFromResponse(
        JSON.parse(
          '{"rate_limits":null,"rate_limits_available":false,"subscription_type":null}',
        ),
        at,
      ),
    ).toEqual({
      checkedAt: at,
      unavailable: {
        message: "Plan limits do not apply to this Claude account.",
        reason: "unsupported",
      },
      windows: [],
    });
  });

  it("reports an unexpected answer as a failed probe", () => {
    expect(
      claudeUsageFromResponse(JSON.parse('{"rate_limits":3}'), at).unavailable,
    ).toEqual({
      message: "Claude returned an unexpected usage answer.",
      reason: "probe_failed",
    });
  });
});
