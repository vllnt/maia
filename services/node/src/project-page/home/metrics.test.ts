import { describe, expect, it } from "vitest";

import { DEFAULT_HOME } from "./home.js";
import { durationMillis, metricStates } from "./metrics.js";

const page = {
  ...DEFAULT_HOME,
  blocks: [
    {
      body: {
        freshness: "PT6H",
        measuredAt: "2026-12-06T00:00:00.000Z",
        value: 3,
      },
      id: "blk_fresh",
      keeper: "node",
      purpose: "Kept every six hours.",
      revision: "1",
      type: "metric",
    },
    {
      body: { freshness: "P1D" },
      id: "blk_never",
      keeper: "node",
      purpose: "Never measured.",
      revision: "1",
      type: "metric",
    },
    {
      body: { measuredAt: "2026-01-01T00:00:00.000Z", value: 1 },
      id: "blk_timeless",
      keeper: "node",
      purpose: "Declares no freshness.",
      revision: "1",
      type: "metric",
    },
  ],
  createdAt: "2026-12-06T00:00:00.000Z",
  id: "project_01",
  order: 0,
  projectId: "project_01",
  revision: "1",
  schemaVersion: "maia.page/v1",
  slug: "home",
  updatedAt: "2026-12-06T00:00:00.000Z",
  updatedBy: { principal: { id: "node", kind: "node" } },
} as const;

describe("metric freshness", () => {
  it("reads days, hours, minutes and seconds", () => {
    expect(durationMillis("P1DT2H3M4S")).toBe(93_784_000);
    expect(durationMillis("PT6H")).toBe(21_600_000);
  });

  it("is stale past its freshness or never measured, and absent without a freshness", () => {
    expect(metricStates(page, "2026-12-06T06:00:00.000Z")).toEqual({
      ["blk_fresh"]: { stale: false },
      ["blk_never"]: { stale: true },
    });
    expect(metricStates(page, "2026-12-06T06:00:00.001Z").blk_fresh).toEqual({
      stale: true,
    });
  });
});
