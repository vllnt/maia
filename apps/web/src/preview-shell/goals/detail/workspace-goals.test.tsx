import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { NOT_OFFERED_HERE } from "../items";
import { type GoalSource, GoalSourceProvider } from "../items";
import type { Goal, GoalLayout } from "../model";
import { goalFilterOf } from "../model";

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
  sessionIds: [],
  state: "ready",
  title: "Cut the bundle size",
  updatedAt: AT,
};

/** A task a person filed in Triage, waiting on a decision. */
const triageGoal: Goal = {
  ...projectGoal,
  id: "task_report",
  priority: "urgent",
  state: "triage",
  title: "Export does nothing on tablets",
};

const source: GoalSource = {
  boardOf: () => ({ goals: [projectGoal, triageGoal], now: AT, sessions: {} }),
  change: () => {
    // These tests read the page and send no change.
  },
  projectsOf: () => [{ id: "project_web", name: "Web" }],
};

const render = (
  initialProject?: string,
  initialLayout?: GoalLayout,
  given: GoalSource = source,
) =>
  renderToStaticMarkup(
    <GoalSourceProvider source={given}>
      <WorkspaceGoals
        {...(initialProject === undefined ? {} : { initialProject })}
        {...(initialLayout === undefined ? {} : { initialLayout })}
        projects={[]}
        workspaceId="workspace_web"
      />
    </GoalSourceProvider>,
  );

/** The headings of the lanes a view shows, in order. */
const lanesOf = (page: string) =>
  [...page.matchAll(/<h2 aria-label="([^"]+)"/gu)].map(([, label]) => label);

describe("the three views", () => {
  it("lists the non-empty lanes, Triage first, with the urgent tag", () => {
    const page = render();
    expect(lanesOf(page)).toEqual(["Triage, 1", "Backlog, 1"]);
    expect(page).toContain(">urgent<");
  });

  it("shows all six lanes on the Board, empty ones included", () => {
    expect(lanesOf(render(undefined, "board"))).toEqual([
      "Triage, 1",
      "Backlog, 1",
      "In progress, 0",
      "In review, 0",
      "Done, 0",
      "Cancelled, 0",
    ]);
  });

  it("queues only what needs a decision in Triage, with Accept and Decline at hand", () => {
    const page = render(undefined, "triage");
    expect(lanesOf(page)).toEqual(["Needs a decision, 1"]);
    expect(page).toContain("Export does nothing on tablets");
    expect(page).not.toContain("Cut the bundle size");
    expect(page).toContain('data-goal-action="accept"');
    expect(page).toContain('data-goal-action="cancel"');
    // One list, its items the tasks: no list nested in a row.
    expect(page.match(/<ul/gu)).toHaveLength(1);
  });

  it("keeps Accept in place but disabled, with the reason, where the host cannot send an update", () => {
    const page = render(undefined, "triage", { ...source, canUpdate: false });
    const button = (kind: string) =>
      new RegExp(`<button[^>]*data-goal-action="${kind}"[^>]*>`, "u").exec(
        page,
      )?.[0];
    expect(button("accept")).toContain('aria-disabled="true"');
    expect(button("accept")).toContain(`title="${NOT_OFFERED_HERE}"`);
    // Decline is `board.task.cancel`, which every host sends.
    expect(button("cancel")).not.toContain("aria-disabled");
  });
});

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
