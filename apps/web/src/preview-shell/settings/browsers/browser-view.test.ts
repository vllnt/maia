import { describe, expect, it } from "vitest";

import { browserRow } from "./browser-view";

import type { PanelSession } from "..";

const NOW = Date.parse("2026-11-25T22:00:00Z");

const session = (patch: Partial<PanelSession> = {}): PanelSession => ({
  browser: "Desktop browser",
  current: false,
  device: "Laptop",
  lastActiveAt: "2026-11-25T17:00:00Z",
  sessionId: "session_a",
  ...patch,
});

describe("browserRow", () => {
  it("names the browser on its device and says when it last acted", () => {
    expect(browserRow(session(), NOW)).toEqual({
      active: "Last active 5h ago",
      current: false,
      name: "Desktop browser on Laptop",
      sessionId: "session_a",
    });
  });

  it("says the browser that asked is active now", () => {
    expect(browserRow(session({ current: true }), NOW)).toMatchObject({
      active: "Active now",
      current: true,
    });
  });

  it("falls back to the date when the time is unreadable", () => {
    expect(browserRow(session({ lastActiveAt: "soon" }), NOW).active).toBe(
      "Last active Unknown time",
    );
  });
});
