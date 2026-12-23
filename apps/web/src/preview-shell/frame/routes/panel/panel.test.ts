import { describe, expect, it } from "vitest";

import { DATA, session, W } from "../testing/routes-fixture";

import { panelOf, sessionRouteOf } from "./panel";

describe("panelOf", () => {
  it("lists a Project's Sessions on its pages and marks the open one", () => {
    expect(
      panelOf(DATA, {
        ...W,
        kind: "project",
        projectId: "pantry",
        view: "settings",
      }),
    ).toEqual({
      sessions: [session("sync", "Fix the sync retry")],
    });
    expect(
      panelOf(DATA, {
        ...W,
        kind: "session",
        projectId: "pantry",
        sessionId: "sync",
      }).selectedSessionId,
    ).toBe("sync");
  });

  it("lists the Sessions an Agent started and its Routines", () => {
    const panel = panelOf(DATA, {
      ...W,
      agentId: "scout",
      kind: "agent",
      sessionId: "scout-child",
    });
    expect(panel.sessions.map(({ id }) => id)).toEqual(["scout-child"]);
    expect(panel.selectedSessionId).toBe("scout-child");
  });

  it("lists nothing for an Agent that started nothing", () => {
    expect(panelOf(DATA, { ...W, agentId: "quiet", kind: "agent" })).toEqual({
      sessions: [],
    });
  });

  it("lists every Session on the Workspace's other pages, no Project first", () => {
    expect(
      panelOf(DATA, { ...W, kind: "goals" }).sessions.map(({ id }) => id),
    ).toEqual(["trip", "sync", "export"]);
    expect(panelOf(DATA).sessions).toHaveLength(3);
  });
});

describe("sessionRouteOf", () => {
  it("opens a Session under the open Agent", () => {
    expect(
      sessionRouteOf(DATA, { ...W, agentId: "scout", kind: "agent" }, "x"),
    ).toEqual({
      ...W,
      agentId: "scout",
      kind: "agent",
      sessionId: "x",
    });
  });

  it("opens a Session under its own Project", () => {
    expect(sessionRouteOf(DATA, { ...W, kind: "goals" }, "export")).toEqual({
      ...W,
      kind: "session",
      projectId: "ledger",
      sessionId: "export",
    });
  });

  it("opens nothing for an unknown Session or outside a Workspace", () => {
    expect(
      sessionRouteOf(DATA, { ...W, kind: "goals" }, "gone"),
    ).toBeUndefined();
    expect(sessionRouteOf(DATA, { kind: "settings" }, "sync")).toBeUndefined();
    expect(sessionRouteOf(DATA, undefined, "sync")).toBeUndefined();
  });
});
