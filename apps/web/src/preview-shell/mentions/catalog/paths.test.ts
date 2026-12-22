import { describe, expect, it } from "vitest";

import { pathOf } from "../../frame";
import { sectionHref } from "../../settings";

import {
  agentPath,
  goalPath,
  projectPath,
  sessionPath,
  settingsPath,
  workspacePath,
} from "./paths";

describe("mention paths", () => {
  it("match the frame's routes for every linked kind", () => {
    const workspaceId = "maia labs";
    expect([
      workspacePath(workspaceId),
      projectPath(workspaceId, "pantry"),
      sessionPath(workspaceId, "s1", "pantry"),
      sessionPath(workspaceId, "s2"),
      agentPath(workspaceId, "agent-release"),
      goalPath(workspaceId, "g-launch"),
    ]).toEqual([
      pathOf({ kind: "workspace", workspaceId }),
      pathOf({
        kind: "project",
        projectId: "pantry",
        view: "home",
        workspaceId,
      }),
      pathOf({
        kind: "session",
        projectId: "pantry",
        sessionId: "s1",
        workspaceId,
      }),
      pathOf({ kind: "loose-session", sessionId: "s2", workspaceId }),
      pathOf({ agentId: "agent-release", kind: "agent", workspaceId }),
      pathOf({ goalId: "g-launch", kind: "goal", workspaceId }),
    ]);
  });

  it("open People and Teams on Settings' Workspace section, not on a retired one", () => {
    expect(settingsPath()).toBe(sectionHref("workspace"));
  });
});
