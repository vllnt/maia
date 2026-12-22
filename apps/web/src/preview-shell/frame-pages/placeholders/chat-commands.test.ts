import { describe, expect, it } from "vitest";

import type { Route } from "../../frame";
import { PREVIEW_DATA } from "../../testing/workspace";

import { commandStepOf, panelHrefOf } from "./chat-commands";

const PROJECT_CHAT: Route = {
  kind: "project",
  projectId: "pantry",
  view: "home",
  workspaceId: "maia-labs",
};
const WORKSPACE: Route = { kind: "workspace", workspaceId: "maia-labs" };

const stepOf = (
  route: Route,
  name: Parameters<typeof commandStepOf>[0]["name"],
  text = "",
) => commandStepOf({ data: PREVIEW_DATA, name, route, text });

describe("a chat's / commands", () => {
  it("adds /task to the Project's board and opens that board", () => {
    expect(stepOf(PROJECT_CHAT, "task", "Ship the notes")).toEqual({
      href: "/preview/w/maia-labs/tasks?project=pantry",
      kind: "add-task",
      projectId: "pantry",
      text: "Ship the notes",
    });
  });

  it("opens the Tasks page without adding when no Project holds the task", () => {
    expect(stepOf(WORKSPACE, "task", "Ship the notes")).toEqual({
      href: "/preview/w/maia-labs/tasks",
      kind: "open",
    });
  });

  it.each<Route>([PROJECT_CHAT, WORKSPACE, { kind: "settings" }])(
    "hands /goal to the Session's goal sheet and never adds a task (%j)",
    (route: Route) => {
      expect(stepOf(route, "goal", "Ship the notes")).toEqual({
        kind: "goal",
        text: "Ship the notes",
      });
    },
  );

  it("opens the Project's New Session with the prompt as its draft", () => {
    expect(stepOf(PROJECT_CHAT, "new", "Fix the build")).toEqual({
      draft: { projectId: "pantry", text: "Fix the build" },
      href: "/preview/w/maia-labs/p/pantry/s/new",
      kind: "open",
    });
  });

  it("opens the Agent or Routine the text names, else Automation, which lists and creates them", () => {
    expect(stepOf(PROJECT_CHAT, "agent", "release MANAGER")).toEqual({
      href: "/preview/w/maia-labs/agents/agent-release",
      kind: "open",
    });
    expect(stepOf(PROJECT_CHAT, "routine", "Nightly build check")).toEqual({
      href: expect.stringContaining("routine-nightly"),
      kind: "open",
    });
    expect(stepOf(PROJECT_CHAT, "agent", "Nobody")).toEqual({
      kind: "panel",
      tab: "automation",
    });
    expect(stepOf(PROJECT_CHAT, "routine", "Nobody")).toEqual({
      kind: "panel",
      tab: "automation",
    });
  });

  it("opens the panel tab for /sessions and /settings", () => {
    expect(stepOf(PROJECT_CHAT, "sessions")).toEqual({
      kind: "panel",
      tab: "home",
    });
    expect(stepOf(PROJECT_CHAT, "settings")).toEqual({
      kind: "panel",
      tab: "settings",
    });
  });

  it("opens the Workspace's Agents and Routines for an unnamed /agent and /routine outside a Project", () => {
    expect(stepOf(WORKSPACE, "agent", "Nobody")).toEqual({
      href: "/preview/w/maia-labs/agents",
      kind: "open",
    });
    expect(stepOf(WORKSPACE, "routine", "Nobody")).toEqual({
      href: "/preview/w/maia-labs/routines",
      kind: "open",
    });
  });
});

const hrefOf = (route: Route, tab: Parameters<typeof panelHrefOf>[2]) =>
  panelHrefOf(PREVIEW_DATA, route, tab);

describe("where a panel tab opens", () => {
  const at = { workspaceId: "maia-labs" } as const;

  it("opens in place where the page's panel holds the Project's tabs", () => {
    expect(hrefOf(PROJECT_CHAT, "settings")).toBeUndefined();
    expect(
      hrefOf({ ...at, agentId: "agent-store-text", kind: "agent" }, "home"),
    ).toBeUndefined();
  });

  it("goes to the Project's page with the tab named from a Session of that Project or of its Agent", () => {
    const session: Route = {
      ...at,
      kind: "session",
      projectId: "pantry",
      sessionId: "s1",
    };
    expect(hrefOf(session, "home")).toBe(
      "/preview/w/maia-labs/p/pantry?panel=home",
    );
    expect(hrefOf(session, "settings")).toBe(
      "/preview/w/maia-labs/p/pantry?panel=settings",
    );
    expect(
      hrefOf(
        { ...at, agentId: "agent-store-text", kind: "agent", sessionId: "s2" },
        "automation",
      ),
    ).toBe("/preview/w/maia-labs/p/pantry?panel=automation");
  });

  it("goes to the Workspace's home or the settings page from a Session in no Project", () => {
    const loose: Route = { ...at, kind: "loose-session", sessionId: "s3" };
    expect(hrefOf(loose, "home")).toBe("/preview/w/maia-labs");
    expect(hrefOf(loose, "settings")).toBe("/preview/settings");
  });
});
