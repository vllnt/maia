import { describe, expect, it } from "vitest";

import {
  agentIn,
  DEFAULT_WORKSPACE_ID,
  EMPTY_DATA,
  projectIn,
  routineIn,
  workspaceOf,
} from "./data";
import { PREVIEW_DATA } from "./testing/workspace";

describe("the shell's empty base", () => {
  it("holds nothing: no Project, Agent, Routine, usage or Workspace list", () => {
    expect(EMPTY_DATA.projects).toEqual([]);
    expect(EMPTY_DATA.usage).toEqual([]);
    expect(EMPTY_DATA.agents).toBeUndefined();
    expect(EMPTY_DATA.assistant).toBeUndefined();
    expect(EMPTY_DATA.routines).toBeUndefined();
    expect(EMPTY_DATA.workspaces).toBeUndefined();
    expect(EMPTY_DATA.panelTools).toBeUndefined();
  });

  it("names the one Workspace that stands for the Node, and no other", () => {
    expect(workspaceOf(DEFAULT_WORKSPACE_ID)?.name).toBe("Workspace");
    expect(workspaceOf(DEFAULT_WORKSPACE_ID, "Studio")?.name).toBe("Studio");
    expect(workspaceOf("maia-labs")).toBeUndefined();
  });
});

describe("the data lookups", () => {
  const project = PREVIEW_DATA.projects[0];

  it("find a Project, an Agent (the Assistant included) and a Routine by id", () => {
    expect(projectIn(PREVIEW_DATA, project?.id ?? "")?.name).toBe(
      project?.name,
    );
    expect(agentIn(PREVIEW_DATA, PREVIEW_DATA.assistant?.id ?? "")?.name).toBe(
      PREVIEW_DATA.assistant?.name,
    );
    const routine = PREVIEW_DATA.routines?.[0];
    expect(routineIn(PREVIEW_DATA, routine?.id ?? "")?.name).toBe(
      routine?.name,
    );
  });

  it("find nothing in the empty base", () => {
    expect(projectIn(EMPTY_DATA, project?.id ?? "")).toBeUndefined();
    expect(agentIn(EMPTY_DATA, "agent-assistant")).toBeUndefined();
    expect(routineIn(EMPTY_DATA, "routine-triage")).toBeUndefined();
  });
});
