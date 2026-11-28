import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { GoalBar } from "./goal-bar";

const ignore = () => {
  // The markup alone is under test: nothing happens on a press.
};

const GOAL = { column: "in-progress", text: "Keep prices in sync" } as const;

describe("GoalBar", () => {
  it("shows the goal, its state and an Edit button", () => {
    const html = renderToStaticMarkup(<GoalBar goal={GOAL} onEdit={ignore} />);
    expect(html).toContain("Goal: ");
    expect(html).toContain("Keep prices in sync");
    expect(html).toContain("In progress");
    expect(html).toContain(">Edit<");
  });

  it("stays read-only without an edit handler", () => {
    const html = renderToStaticMarkup(<GoalBar goal={GOAL} />);
    expect(html).not.toContain(">Edit<");
    expect(html).toContain('aria-label="Goal"');
  });

  it("marks each state with its own shape", () => {
    const shapes = (
      ["backlog", "in-progress", "done", "failed", "cancelled"] as const
    ).map((column) =>
      renderToStaticMarkup(<GoalBar goal={{ column, text: "x" }} />),
    );
    expect(new Set(shapes).size).toBe(5);
  });
});
