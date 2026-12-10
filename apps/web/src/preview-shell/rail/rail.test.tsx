import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import {
  NodeSwitchProvider,
  type NodeSwitchView,
  PageNode,
} from "../node-switch";
import {
  type FleetHealth,
  FleetHealthProvider,
  MachineHealthCard,
} from "../settings/machines";
import { PREVIEW_DATA } from "../testing/workspace";

import { Rail } from "./rail";

const LOCAL = { key: "local", label: "This machine", reachable: true };

const VIEW: NodeSwitchView = {
  current: { ...LOCAL, live: true },
  nodes: [LOCAL, { key: "remote:node-b", label: "node-b", reachable: true }],
  onSelect: () => {
    // Nothing to pick in a static render.
  },
};

const overloadedHosts = (): FleetHealth => ({
  active: new Map(),
  diskIncidents: new Map(),
  hosts: ["local", "remote:node-b", "remote:node-c"].map((id, hostIndex) => ({
    health: {
      contributors: Array.from({ length: 5 }, (_, row) => ({
        cpuPercent: 180 - row * 10,
        projectId: "project_web",
        rssBytes: 2 * 1024 ** 3,
        sampleWindowMs: 5000,
        sessionId: `session_${String(hostIndex)}_${String(row)}`,
        title: `Heavy task ${String(hostIndex)}-${String(row)}`,
      })),
      observedAt: "2026-12-09T12:00:00.000Z",
      pressure: { level: "overloaded" as const, resources: ["cpu", "memory"] },
    },
    id,
    name: id === "local" ? "This machine" : id.replace("remote:", ""),
  })),
  now: Date.parse("2026-12-09T12:00:00.000Z"),
  transitions: [],
});

describe("the rail", () => {
  it("holds no Node select, where the host reaches several Nodes: the choice lives in page headers and create flows", () => {
    const rail = renderToStaticMarkup(
      <NodeSwitchProvider value={VIEW}>
        <Rail projects={PREVIEW_DATA.projects} />
      </NodeSwitchProvider>,
    );
    expect(rail).toContain('aria-label="Workspace"');
    expect(rail).not.toContain("<select");
    expect(rail).not.toContain("node-b");
    // The same view gives a page header its select.
    expect(
      renderToStaticMarkup(
        <NodeSwitchProvider value={VIEW}>
          <PageNode />
        </NodeSwitchProvider>,
      ),
    ).toContain("<select");
  });

  it("bounds Machine health scroll height above Settings and wires culprit rows into rail keyboard navigation", () => {
    const rail = renderToStaticMarkup(
      <NodeSwitchProvider value={VIEW}>
        <FleetHealthProvider
          dismissDisk={() => {
            // Static render dismisses nothing.
          }}
          value={overloadedHosts()}
        >
          <Rail
            health={<MachineHealthCard />}
            projects={PREVIEW_DATA.projects}
          />
        </FleetHealthProvider>
      </NodeSwitchProvider>,
    );
    expect(rail).toContain('aria-label="Machine health"');
    expect(rail).toContain("max-h-[min(16rem,40dvh)] shrink-0 overflow-y-auto");
    expect(rail.indexOf('aria-label="Machine health"')).toBeLessThan(
      rail.indexOf(">Settings</span>"),
    );
    expect(rail).toContain('data-rail-row=""');
    expect(rail).toContain("Heavy task 2-4");
    const lone = renderToStaticMarkup(
      <FleetHealthProvider
        dismissDisk={() => {
          // Static render dismisses nothing.
        }}
        value={overloadedHosts()}
      >
        <Rail health={<MachineHealthCard />} projects={PREVIEW_DATA.projects} />
      </FleetHealthProvider>,
    );
    expect(lone).toContain(
      'href="/preview/w/node/p/project_web/s/session_0_0"',
    );
  });
});
