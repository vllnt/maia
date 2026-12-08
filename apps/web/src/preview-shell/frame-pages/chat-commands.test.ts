import { describe, expect, it } from "vitest";

import type { Route } from "../frame";
import { PREVIEW_DATA } from "../testing/workspace";

import { commandStepOf } from "./chat-commands";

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
  it("adds /goal to the Project's board and opens that board", () => {
    expect(stepOf(PROJECT_CHAT, "goal", "Ship the notes")).toEqual({
      href: "/preview/w/maia-labs/goals?project=pantry",
      kind: "add-goal",
      projectId: "pantry",
      text: "Ship the notes",
    });
  });

  it("opens the Goals page without adding when no Project holds the goal", () => {
    expect(stepOf(WORKSPACE, "goal", "Ship the notes")).toEqual({
      href: "/preview/w/maia-labs/goals",
      kind: "open",
    });
  });

  it("opens the Project's New Session with the task as its draft", () => {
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
});
