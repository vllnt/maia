import { describe, expect, it } from "vitest";

import { W } from "../testing/routes-fixture";

import {
  hasProjectPanel,
  pathOf,
  projectPanelHrefOf,
  projectViewOf,
  type Route,
  routeOfSegments,
  shownSessionIdOf,
} from "./address";

const ROUTES: readonly (readonly [string, Route])[] = [
  ["/preview/settings", { kind: "settings" }],
  ["/preview/w/home", { ...W, kind: "workspace" }],
  ["/preview/w/home/new", { ...W, kind: "new" }],
  ["/preview/w/home/tasks", { ...W, kind: "goals" }],
  ["/preview/w/home/tasks/g1", { ...W, goalId: "g1", kind: "goal" }],
  ["/preview/w/home/agents", { ...W, kind: "agents" }],
  ["/preview/w/home/agents/scout", { ...W, agentId: "scout", kind: "agent" }],
  [
    "/preview/w/home/agents/scout/s/scout-child",
    { ...W, agentId: "scout", kind: "agent", sessionId: "scout-child" },
  ],
  ["/preview/w/home/routines", { ...W, kind: "routines" }],
  ["/preview/w/home/inbox", { ...W, kind: "inbox" }],
  ["/preview/w/home/s/new", { ...W, kind: "new-loose" }],
  [
    "/preview/w/home/s/trip",
    { ...W, kind: "loose-session", sessionId: "trip" },
  ],
  ["/preview/w/home/routines/r1", { ...W, kind: "routine", routineId: "r1" }],
  [
    "/preview/w/home/p/pantry",
    { ...W, kind: "project", projectId: "pantry", view: "home" },
  ],
  [
    "/preview/w/home/p/pantry/s/new",
    { ...W, kind: "new-session", projectId: "pantry" },
  ],
  [
    "/preview/w/home/p/pantry/s/sync",
    { ...W, kind: "session", projectId: "pantry", sessionId: "sync" },
  ],
  [
    "/preview/w/home/p/pantry/routines/r1",
    { ...W, kind: "project-routine", projectId: "pantry", routineId: "r1" },
  ],
];

const segmentsOf = (path: string) => path.split("/").slice(2);

describe("routeOfSegments and pathOf", () => {
  it.each(ROUTES)("reads %s", (path, route) => {
    expect(routeOfSegments(segmentsOf(path))).toEqual(route);
  });

  it.each(ROUTES)("writes the path of %s", (path, route) => {
    expect(pathOf(route)).toBe(path);
  });

  it("reads the Tasks page's old /goals address as the Tasks page", () => {
    expect(routeOfSegments(segmentsOf("/preview/w/home/goals"))).toEqual({
      ...W,
      kind: "goals",
    });
    expect(routeOfSegments(segmentsOf("/preview/w/home/goals/g1"))).toEqual({
      ...W,
      goalId: "g1",
      kind: "goal",
    });
  });

  it("reads a Project's Routines address as its Home, where its Routines live", () => {
    expect(
      routeOfSegments(segmentsOf("/preview/w/home/p/pantry/routines")),
    ).toEqual({ ...W, kind: "project", projectId: "pantry", view: "home" });
  });

  it("writes a Project's Settings tab as a search param", () => {
    expect(
      pathOf({ ...W, kind: "project", projectId: "pantry", view: "settings" }),
    ).toBe("/preview/w/home/p/pantry?panel=settings");
  });

  it("writes a Project's GitHub tab as a search param and reads it back", () => {
    const path = pathOf({
      ...W,
      kind: "project",
      projectId: "pantry",
      view: "github",
    });
    expect(path).toBe("/preview/w/home/p/pantry?panel=github");
  });

  it("reads a settings sub-page as settings with its section, and writes it back", () => {
    const route = routeOfSegments(["settings", "account"]);
    expect(route).toEqual({ kind: "settings", section: "account" });
    expect(route === undefined ? undefined : pathOf(route)).toBe(
      "/preview/settings/account",
    );
  });

  it.each([
    [[]],
    [["w"]],
    [["x", "home"]],
    [["w", "home", "p"]],
    [["w", "home", "p", "pantry", "nope"]],
    [["w", "home", "p", "pantry", "settings"]],
    [["w", "home", "p", "pantry", "s"]],
    [["w", "home", "unknown"]],
  ])("names no page for %j", (segments) => {
    expect(routeOfSegments(segments)).toBeUndefined();
  });

  it("decodes and encodes ids", () => {
    const route = {
      ...W,
      kind: "project",
      projectId: "a b/c",
      view: "home",
    } as const;
    expect(pathOf(route)).toBe("/preview/w/home/p/a%20b%2Fc");
    expect(routeOfSegments(["w", "home", "p", "a%20b%2Fc"])).toEqual(route);
    expect(routeOfSegments(["w", "home", "p", "%E0%A4%A"])).toMatchObject({
      projectId: "%E0%A4%A",
    });
  });
});

describe("hasProjectPanel", () => {
  it("shows the right panel on Project, Session and Agent chat pages", () => {
    [
      "w/ws/p/pantry",
      "w/ws/p/pantry/s/one",
      "w/ws/p/pantry/s/new",
      "w/ws/s/one",
      "w/ws/s/new",
      "w/ws/agents/scout",
    ].forEach((path) => {
      expect([path, hasProjectPanel(routeOfSegments(path.split("/")))]).toEqual(
        [path, true],
      );
    });
  });

  it("hides it on the pages with no Project, so their views get the width", () => {
    [
      "w/ws",
      "w/ws/inbox",
      "w/ws/tasks",
      "w/ws/tasks/g1",
      "w/ws/goals",
      "w/ws/agents",
      "w/ws/routines",
      "w/ws/routines/r1",
      "w/ws/p/pantry/routines/r1",
      "w/ws/new",
      "settings",
    ].forEach((path) => {
      expect([path, hasProjectPanel(routeOfSegments(path.split("/")))]).toEqual(
        [path, false],
      );
    });
    expect(hasProjectPanel()).toBe(false);
  });
});

describe("shownSessionIdOf and projectPanelHrefOf", () => {
  it("names the Session a Project's, a loose or an Agent's page shows, and none elsewhere", () => {
    expect(
      shownSessionIdOf({
        ...W,
        kind: "session",
        projectId: "p",
        sessionId: "a",
      }),
    ).toBe("a");
    expect(
      shownSessionIdOf({ ...W, kind: "loose-session", sessionId: "b" }),
    ).toBe("b");
    expect(
      shownSessionIdOf({ ...W, agentId: "x", kind: "agent", sessionId: "c" }),
    ).toBe("c");
    expect(shownSessionIdOf({ ...W, agentId: "x", kind: "agent" })).toBe(
      undefined,
    );
    expect(
      shownSessionIdOf({ ...W, kind: "project", projectId: "p", view: "home" }),
    ).toBe(undefined);
  });

  it("names every panel tab in the address, Home too", () => {
    expect(projectPanelHrefOf("home", "ledger", "home")).toBe(
      "/preview/w/home/p/ledger?panel=home",
    );
    expect(projectPanelHrefOf("home", "ledger", "github")).toBe(
      "/preview/w/home/p/ledger?panel=github",
    );
  });
});

describe("projectViewOf", () => {
  it("reads the panel tab, Home by default", () => {
    expect(projectViewOf("settings")).toBe("settings");
    expect(projectViewOf("github")).toBe("github");
    expect(projectViewOf("agents")).toBe("home");
    expect(projectViewOf()).toBe("home");
  });
});
