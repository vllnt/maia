import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import {
  type FleetHealth,
  FleetHealthProvider,
  type FleetHost,
  MachineHealthCard,
} from "./fleet-health";

const healthOf = (
  cpuUsedPercent: number,
  memoryAvailableGib: number,
  level: "ok" | "overloaded" | "warn" = "ok",
): NonNullable<FleetHost["health"]> => ({
  cpuUsedPercent,
  diskFreeGib: 512,
  diskTotalGib: 1024,
  memoryAvailableGib,
  memoryTotalGib: 64,
  observedAt: "2026-12-10T04:00:00.000Z",
  pressure:
    level === "ok"
      ? { level: "ok", resources: [] }
      : { level, resources: ["cpu"] },
});

const renderCard = (hosts: readonly FleetHost[]) => {
  const value: FleetHealth = {
    active: new Map(),
    diskIncidents: new Map(),
    hosts,
    now: Date.parse("2026-12-10T04:00:00.000Z"),
    transitions: [],
  };
  return renderToStaticMarkup(
    <FleetHealthProvider dismissDisk={vi.fn()} value={value}>
      <MachineHealthCard forceVisible />
    </FleetHealthProvider>,
  );
};

describe("MachineHealthCard", () => {
  it("renders a single Node with distinct name, mono id, status, one hide button, and own meters without resources filler", () => {
    const html = renderCard([
      {
        health: healthOf(12, 40),
        id: "node-local",
        name: "Build machine",
      },
    ]);
    expect(html).toContain("Build machine");
    expect(html).toContain("node-local");
    expect(html).toContain("Healthy");
    expect(html).toContain("12%");
    expect(html).not.toContain("resources");
    expect(html).not.toContain("Nodes");
    expect(html.match(/aria-label="Hide resource meters"/gu)).toHaveLength(1);
    expect(html.match(/aria-label="Resource meters"/gu)).toHaveLength(1);
  });

  it("renders multi-Node card with count header, single hide button, ordered rows, and per-Node meters inside each li", () => {
    const html = renderCard([
      {
        health: healthOf(14, 48, "ok"),
        id: "local",
        name: "Build machine",
      },
      {
        health: healthOf(92, 4, "overloaded"),
        id: "remote:gpu-1",
        name: "GPU box",
      },
      {
        health: healthOf(55, 20, "warn"),
        id: "remote:runner-2",
        name: "remote:runner-2",
      },
    ]);
    expect(html).toContain("3 Nodes");
    expect(html).toContain("Current");
    expect(html).toContain("Build machine");
    expect(html).toContain("local");
    expect(html).toContain("GPU box");
    expect(html).toContain("remote:gpu-1");
    expect(html).toContain("remote:runner-2");
    expect(html).toContain("14%");
    expect(html).toContain("92%");
    expect(html).toContain("55%");
    expect(html).not.toContain("resources");
    expect(html.match(/aria-label="Hide resource meters"/gu)).toHaveLength(1);
    expect(html.match(/aria-label="Resource meters"/gu)).toHaveLength(3);
    // Active node first, then overloaded, then warn.
    expect(html.indexOf("Build machine")).toBeLessThan(html.indexOf("GPU box"));
    expect(html.indexOf("GPU box")).toBeLessThan(
      html.indexOf("remote:runner-2"),
    );
  });
});
