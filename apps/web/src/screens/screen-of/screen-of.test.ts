import { describe, expect, it } from "vitest";

import { pathOf, type Route } from "../../preview-shell/frame";
import { shellSegmentsOf } from "../../preview-shell/navigation";

import { documentTitleOf, screenOf } from "./screen-of";

const at = (path: string) => screenOf(shellSegmentsOf(path));

const ROUTES: readonly Exclude<Route, { readonly kind: "settings" }>[] = [
  { kind: "workspace", workspaceId: "w1" },
  { kind: "agents", workspaceId: "w1" },
  { agentId: "a1", kind: "agent", workspaceId: "w1" },
  { agentId: "a1", kind: "agent", sessionId: "s1", workspaceId: "w1" },
  { kind: "goals", workspaceId: "w1" },
  { goalId: "g1", kind: "goal", workspaceId: "w1" },
  { kind: "inbox", workspaceId: "w1" },
  { kind: "new", workspaceId: "w1" },
  { kind: "new-loose", workspaceId: "w1" },
  { kind: "loose-session", sessionId: "s1", workspaceId: "w1" },
  { kind: "routines", workspaceId: "w1" },
  { kind: "routine", routineId: "r1", workspaceId: "w1" },
  { kind: "project", projectId: "p1", view: "home", workspaceId: "w1" },
  { kind: "new-session", projectId: "p1", workspaceId: "w1" },
  { kind: "session", projectId: "p1", sessionId: "s1", workspaceId: "w1" },
  {
    kind: "project-routine",
    projectId: "p1",
    routineId: "r1",
    workspaceId: "w1",
  },
];

describe("the screen an address under /preview names", () => {
  it("opens the first Workspace at /preview itself", () => {
    expect(at("/preview")).toEqual({ kind: "opening" });
  });

  it.each(ROUTES)(
    "names the Workspace page $kind from its own path",
    (route) => {
      expect(at(pathOf(route))).toEqual({ kind: "route", route });
    },
  );

  it("keeps ids that need escaping", () => {
    expect(at("/preview/w/a%20b/s/x%2Fy")).toEqual({
      kind: "route",
      route: { kind: "loose-session", sessionId: "x/y", workspaceId: "a b" },
    });
  });

  it("names the pages the route parser leaves out", () => {
    expect(at("/preview/onboarding")).toEqual({ kind: "onboarding" });
    expect(at("/preview/w/w1/agents/a1/settings")).toEqual({
      agentId: "a1",
      kind: "agent-settings",
      workspaceId: "w1",
    });
    expect(at("/preview/w/w1/p/p1/routines")).toEqual({
      kind: "project-routines",
      projectId: "p1",
      workspaceId: "w1",
    });
  });

  it("names Settings' pages, and a section that does not exist as missing inside Settings", () => {
    expect(at("/preview/settings")).toEqual({
      kind: "settings",
      page: { kind: "default" },
    });
    expect(at("/preview/settings/machines")).toEqual({
      kind: "settings",
      page: { kind: "machines" },
    });
    expect(at("/preview/settings/machines/m%201")).toEqual({
      kind: "settings",
      page: { id: "m 1", kind: "machine" },
    });
    expect(at("/preview/settings/no-such-section")).toEqual({
      kind: "settings",
      page: { kind: "missing" },
    });
    expect(at("/preview/settings/node/extra")).toEqual({
      kind: "settings",
      page: { kind: "missing" },
    });
  });

  it("opens the new home of a section that moved", () => {
    expect(at("/preview/settings/updates")).toEqual({
      kind: "settings",
      page: { kind: "moved", to: { section: "node" } },
    });
    expect(at("/preview/settings/routines")).toEqual({
      kind: "settings",
      page: { kind: "moved", to: { screen: "routines" } },
    });
    expect(at("/preview/settings/updates/extra")).toEqual({
      kind: "settings",
      page: { kind: "missing" },
    });
  });

  it.each([
    "/preview/nowhere",
    "/preview/w",
    "/preview/w/w1/tasks/g1/extra",
    "/preview/w/w1/goals/g1/extra",
    "/preview/w/w1/inbox/i1",
    "/preview/w/w1/agents/a1/x/y",
    "/preview/w/w1/p/p1/s",
    "/preview/onboarding/more",
  ])("says not found for %s, an address no page had", (path) => {
    expect(at(path)).toEqual({ kind: "not-found" });
  });

  it("opens the Tasks page and a task at their old /goals addresses", () => {
    expect(at("/preview/w/w1/goals")).toEqual(at("/preview/w/w1/tasks"));
    expect(at("/preview/w/w1/goals/g1")).toEqual(at("/preview/w/w1/tasks/g1"));
    expect(at("/preview/w/w1/goals/g1").kind).toBe("route");
  });
});

describe("the document title of a screen", () => {
  it("is the route's own name before the app's, as the route metadata named it", () => {
    expect(documentTitleOf(at("/preview/w/w1"))).toBe("Workspace · Maia");
    expect(documentTitleOf(at("/preview/w/w1/tasks"))).toBe("Tasks · Maia");
    expect(documentTitleOf(at("/preview/w/w1/goals"))).toBe("Tasks · Maia");
    expect(documentTitleOf(at("/preview/w/w1/agents/a1/s/s1"))).toBe(
      "Session · Maia",
    );
    expect(documentTitleOf(at("/preview/w/w1/p/p1"))).toBe("Project · Maia");
    expect(documentTitleOf(at("/preview/settings/machines"))).toBe(
      "Machines · Settings · Maia",
    );
    expect(documentTitleOf(at("/preview"))).toBe("Maia");
  });
});
