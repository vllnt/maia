import { describe, expect, it } from "vitest";

import { previewGoalLinksOf } from "./links";

describe("previewGoalLinksOf", () => {
  const links = previewGoalLinksOf("maia-labs");

  it("builds the Workspace's task, Project and Agent routes", () => {
    expect(links.goal("g 1")).toBe("/preview/w/maia-labs/tasks/g%201");
    expect(links.goals()).toBe("/preview/w/maia-labs/tasks");
    expect(links.goals("pantry")).toBe(
      "/preview/w/maia-labs/tasks?project=pantry",
    );
    expect(links.agent("agent-release")).toBe(
      "/preview/w/maia-labs/agents/agent-release",
    );
  });

  it("links a Project Session to its page and an Agent's own Session nowhere", () => {
    const session = {
      executor: "alpha",
      id: "s1",
      status: "running",
      statusLine: "",
      title: "",
    } as const;
    expect(links.session({ ...session, projectId: "pantry" })).toBe(
      "/preview/w/maia-labs/p/pantry/s/s1",
    );
    expect(links.session(session)).toBeUndefined();
  });
});
