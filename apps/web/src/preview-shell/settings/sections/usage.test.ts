import { describe, expect, it } from "vitest";

import {
  connectionStatus,
  meterOf,
  unavailableText,
  usageTone,
  windowLabel,
} from "./usage";

const NOW = Date.parse("2026-11-25T22:00:00Z");

describe("windowLabel", () => {
  it("uses the window's length in its largest whole unit", () => {
    expect(
      windowLabel({
        id: "a",
        kind: "session",
        usedPercent: 1,
        windowMinutes: 300,
      }),
    ).toBe("5h");
    expect(
      windowLabel({
        id: "a",
        kind: "weekly",
        usedPercent: 1,
        windowMinutes: 10_080,
      }),
    ).toBe("7d");
    expect(
      windowLabel({
        id: "a",
        kind: "other",
        usedPercent: 1,
        windowMinutes: 90,
      }),
    ).toBe("90m");
  });

  it("falls back to the kind, or to the id for `other`", () => {
    expect(windowLabel({ id: "a", kind: "weekly", usedPercent: 1 })).toBe(
      "weekly",
    );
    expect(windowLabel({ id: "burst", kind: "other", usedPercent: 1 })).toBe(
      "burst",
    );
  });
});

describe("usageTone", () => {
  it("is calm below 80, warns from 80 and blocks at 100", () => {
    expect(usageTone(0)).toBe("muted");
    expect(usageTone(79.9)).toBe("muted");
    expect(usageTone(80)).toBe("needs-you");
    expect(usageTone(99.9)).toBe("needs-you");
    expect(usageTone(100)).toBe("failed");
  });
});

describe("meterOf", () => {
  it("keeps the Node's figure and words the reset from the clock", () => {
    expect(
      meterOf(
        {
          id: "five_hour",
          kind: "session",
          resetsAt: "2026-11-25T22:40:00Z",
          usedPercent: 81.25,
          windowMinutes: 300,
        },
        NOW,
      ),
    ).toEqual({
      figure: "81.3%",
      id: "five_hour",
      label: "5h",
      percent: 81.25,
      reset: "resets in 40m",
      tone: "needs-you",
    });
  });

  it("clamps the bar into 0 to 100 and leaves the reset out when there is none", () => {
    const meter = meterOf({ id: "w", kind: "weekly", usedPercent: 130 }, NOW);
    expect(meter.percent).toBe(100);
    expect(meter.tone).toBe("failed");
    expect(meter).not.toHaveProperty("reset");
  });

  it("words a reset that already passed", () => {
    expect(
      meterOf(
        {
          id: "w",
          kind: "weekly",
          resetsAt: "2026-11-25T21:00:00Z",
          usedPercent: 5,
        },
        NOW,
      ).reset,
    ).toBe("resets 1h ago");
  });
});

describe("unavailableText", () => {
  it("prefers the Node's own message", () => {
    expect(
      unavailableText({
        message: "Sign in at the provider.",
        reason: "signedOut",
      }),
    ).toBe("Sign in at the provider.");
  });

  it("has a plain line for every reason", () => {
    const reasons = ["probeFailed", "signedOut", "unsupported"] as const;
    expect(
      reasons.every((reason) => unavailableText({ reason }).endsWith(".")),
    ).toBe(true);
  });
});

describe("connectionStatus", () => {
  it("is ready when enabled and not limited", () => {
    expect(connectionStatus({ state: "enabled" }, NOW)).toEqual({
      label: "Ready",
      tone: "done",
    });
  });

  it("is limited until the instant the Node named", () => {
    expect(
      connectionStatus(
        { limitedUntil: "2026-11-25T23:10:00Z", state: "enabled" },
        NOW,
      ),
    ).toEqual({ label: "Limited, resumes in 1h", tone: "needs-you" });
  });

  it("is ready again once the limit has passed", () => {
    expect(
      connectionStatus(
        { limitedUntil: "2026-11-25T21:00:00Z", state: "enabled" },
        NOW,
      ).label,
    ).toBe("Ready");
  });

  it("is disabled whatever the limit says", () => {
    expect(
      connectionStatus(
        { limitedUntil: "2026-11-25T23:10:00Z", state: "disabled" },
        NOW,
      ),
    ).toEqual({ label: "Disabled", tone: "muted" });
  });
});
