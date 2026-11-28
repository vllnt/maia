import { describe, expect, it } from "vitest";

import { usageLevelOf } from "./usage-level";

const IN = { workspaceId: "workspace_one" };

describe("the Usage pane's level", () => {
  it("covers the Session in view first", () => {
    expect(
      usageLevelOf({
        ...IN,
        kind: "session",
        projectId: "project_one",
        sessionId: "session_one",
      }),
    ).toEqual({ kind: "session", sessionId: "session_one" });
    expect(
      usageLevelOf({
        ...IN,
        agentId: "agent_one",
        kind: "agent",
        sessionId: "session_two",
      }),
    ).toEqual({ kind: "session", sessionId: "session_two" });
  });

  it("covers an Agent's chat as the Agent, and a Project page as the Project", () => {
    expect(
      usageLevelOf({ ...IN, agentId: "agent_one", kind: "agent" }),
    ).toEqual({ agentId: "agent_one", kind: "agent" });
    expect(
      usageLevelOf({
        ...IN,
        kind: "project",
        projectId: "project_one",
        view: "home",
      }),
    ).toEqual({ kind: "project", projectId: "project_one" });
  });

  it("falls back to the Workspace, and has none on Settings", () => {
    expect(usageLevelOf({ ...IN, kind: "goals" })).toEqual({
      kind: "workspace",
      workspaceId: "workspace_one",
    });
    expect(usageLevelOf({ kind: "settings" })).toBeUndefined();
    expect(usageLevelOf()).toBeUndefined();
  });
});
