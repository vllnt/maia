import { describe, expect, it } from "vitest";

import type { PreviewData } from "../../..";
import { pathOf } from "../address";
import { agent, DATA, W } from "../testing/routes-fixture";

import { agentsOf, dockProjectIdOf, railRouteOf, railTargetOf } from "./rail";

describe("railTargetOf", () => {
  it.each([
    [{ ...W, agentId: "assistant", kind: "agent" }, { kind: "assistant" }],
    [
      { ...W, agentId: "scout", kind: "agent" },
      { agentId: "scout", kind: "agent" },
    ],
    [{ ...W, kind: "inbox" }, { kind: "inbox" }],
    [{ ...W, kind: "agents" }, { kind: "agents" }],
    [{ ...W, goalId: "g", kind: "goal" }, { kind: "goals" }],
    [{ ...W, kind: "routine", routineId: "r" }, { kind: "routines" }],
    [{ kind: "settings" }, { kind: "settings" }],
    [
      { ...W, kind: "session", projectId: "pantry", sessionId: "s" },
      { kind: "project", projectId: "pantry", sessionId: "s" },
    ],
    [
      { ...W, kind: "new-session", projectId: "pantry" },
      { kind: "project", projectId: "pantry" },
    ],
    [
      { ...W, kind: "project-routine", projectId: "pantry", routineId: "r" },
      { kind: "project", projectId: "pantry" },
    ],
    [{ ...W, kind: "workspace" }, { kind: "assistant" }],
    [{ ...W, kind: "new-loose" }, undefined],
    [{ ...W, kind: "loose-session", sessionId: "trip" }, undefined],
    [{ ...W, kind: "new" }, undefined],
  ] as const)("highlights the row of %j", (route, target) => {
    expect(railTargetOf(route, "assistant")).toEqual(target);
  });
});

describe("railRouteOf", () => {
  it("leads each rail row to its page", () => {
    expect(
      pathOf(railRouteOf("home", { kind: "assistant" }, "assistant")),
    ).toBe("/preview/w/home/agents/assistant");
    expect(pathOf(railRouteOf("home", { kind: "assistant" }))).toBe(
      "/preview/w/home/agents",
    );
    expect(pathOf(railRouteOf("home", { kind: "goals" }))).toBe(
      "/preview/w/home/tasks",
    );
    expect(pathOf(railRouteOf("home", { kind: "routines" }))).toBe(
      "/preview/w/home/routines",
    );
    expect(pathOf(railRouteOf("home", { kind: "inbox" }))).toBe(
      "/preview/w/home/inbox",
    );
    expect(
      pathOf(railRouteOf("home", { agentId: "scout", kind: "agent" })),
    ).toBe("/preview/w/home/agents/scout");
    expect(
      pathOf(railRouteOf("home", { kind: "project", projectId: "ledger" })),
    ).toBe("/preview/w/home/p/ledger");
    expect(
      pathOf(
        railRouteOf("home", {
          kind: "project",
          projectId: "ledger",
          sessionId: "s1",
        }),
      ),
    ).toBe("/preview/w/home/p/ledger/s/s1");
    expect(pathOf(railRouteOf("home", { kind: "settings" }))).toBe(
      "/preview/settings",
    );
    expect(
      pathOf(railRouteOf("home", { kind: "workspace", workspaceId: "studio" })),
    ).toBe("/preview/w/studio");
  });
});

describe("agentsOf", () => {
  it("puts the Assistant first", () => {
    expect(agentsOf(DATA).map(({ id }) => id)).toEqual([
      "assistant",
      "scout",
      "quiet",
    ]);
  });
});

describe("dockProjectIdOf", () => {
  const scoped: PreviewData = {
    ...DATA,
    agents: [
      { ...agent("scout"), scope: { kind: "project", projectId: "ledger" } },
      agent("quiet"),
    ],
  };

  it("takes the Project of an Agent of one Project, so its dock lists that Project's Agents", () => {
    expect(
      dockProjectIdOf(scoped, { ...W, agentId: "scout", kind: "agent" }),
    ).toBe("ledger");
  });

  it("takes the route's own Project, and none for a Workspace Agent", () => {
    expect(
      dockProjectIdOf(scoped, {
        ...W,
        kind: "project",
        projectId: "pantry",
        view: "settings",
      }),
    ).toBe("pantry");
    expect(
      dockProjectIdOf(scoped, { ...W, agentId: "quiet", kind: "agent" }),
    ).toBeUndefined();
    expect(
      dockProjectIdOf(scoped, { ...W, kind: "workspace" }),
    ).toBeUndefined();
  });
});
