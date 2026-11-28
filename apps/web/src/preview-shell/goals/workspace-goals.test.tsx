import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { goalFilterOf } from "./board";
import type { Goal } from "./model";
import { type GoalSource, GoalSourceProvider } from "./store";
import { WorkspaceGoals } from "./workspace-goals";

const AT = "2026-11-25T20:00:00.000Z";

/** A goal of the Node: every one sits in a Project's board. */
const projectGoal: Goal = {
  activity: [],
  createdAt: AT,
  description: "",
  id: "task_bundle",
  labels: [],
  needs: [],
  path: "goals",
  priority: "normal",
  projectId: "project_web",
  reviewerIds: [],
  sessionIds: [],
  state: "ready",
  title: "Cut the bundle size",
  updatedAt: AT,
  watcherIds: [],
};

const source: GoalSource = {
  boardOf: () => ({ goals: [projectGoal], now: AT, sessions: {} }),
  change: () => {
    // These tests read the page and send no change.
  },
  projectsOf: () => [{ id: "project_web", name: "Web" }],
};

const render = (initialProject?: string) =>
  renderToStaticMarkup(
    <GoalSourceProvider source={source}>
      <WorkspaceGoals
        {...(initialProject === undefined ? {} : { initialProject })}
        projects={[]}
        workspaceId="workspace_web"
      />
    </GoalSourceProvider>,
  );

describe("the Workspace goals page", () => {
  it("opens on any scope, so the Node's Project goals show from the start", () => {
    expect(goalFilterOf()).toStrictEqual({});
    const page = render();
    expect(page).toContain("Cut the bundle size");
    expect(page).not.toContain("No goals");
  });

  it("opens on the Project the address names", () => {
    expect(goalFilterOf("project_web")).toStrictEqual({
      project: "project_web",
    });
    expect(render("project_web")).toContain("Cut the bundle size");
    expect(render("project_docs")).not.toContain("Cut the bundle size");
  });
});
