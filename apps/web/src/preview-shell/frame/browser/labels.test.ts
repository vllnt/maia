import { describe, expect, it } from "vitest";

import type { PreviewData } from "../..";

import { crumbLabelsOf } from "./labels";

const DATA: PreviewData = {
  agents: [
    {
      id: "scout",
      name: "Scout",
      scope: { kind: "workspace", projectIds: [] },
    },
  ],
  agentSessions: {
    scout: [
      {
        age: "1m",
        executor: "alpha",
        id: "scout-child",
        result: "",
        status: "idle",
        statusLine: "",
        title: "Look for regressions",
        when: "1m ago",
      },
    ],
  },
  conversations: {},
  picker: { effort: "High", model: "Model" },
  projects: [
    {
      avatar: { initial: "P", tone: 1 },
      id: "pantry",
      name: "Pantry",
      sessions: [],
      unread: 0,
    },
  ],
  usage: [],
  workspaces: [{ id: "home", name: "Home Lab" }],
};

const W = { workspaceId: "home" } as const;

describe("crumbLabelsOf", () => {
  it("names the Workspace and the Project", () => {
    expect(
      crumbLabelsOf(DATA, {
        ...W,
        kind: "project",
        projectId: "pantry",
        view: "home",
      }),
    ).toEqual({ project: "Pantry", workspace: "Home Lab" });
  });

  it("names an Agent and a Session it started", () => {
    expect(
      crumbLabelsOf(DATA, {
        ...W,
        agentId: "scout",
        kind: "agent",
        sessionId: "scout-child",
      }),
    ).toEqual({
      agent: "Scout",
      session: "Look for regressions",
      workspace: "Home Lab",
    });
  });

  it("leaves unknown ids and Settings to the trail's fallback", () => {
    expect(
      crumbLabelsOf(DATA, {
        kind: "session",
        projectId: "gone",
        sessionId: "x",
        workspaceId: "nope",
      }),
    ).toEqual({});
    expect(crumbLabelsOf(DATA, { kind: "settings" })).toEqual({});
    expect(crumbLabelsOf(DATA)).toEqual({});
  });
});
