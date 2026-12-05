import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { GOAL } from "../testing/goal-fixtures";

import { GoalFields } from "./fields";
import { GoalView } from "./section";

const ignore = () => {
  // The markup alone is under test: nothing happens on a change.
};

const VERSION_ONE = {
  digest: GOAL.digest,
  dod: [{ run: "pnpm test", text: "Tests pass." }],
  setAt: "2026-12-05T09:00:00.000Z",
  setBy: "actor_session_parent",
  text: "Ship the slice.",
  version: 1,
};

describe("a Session's goal", () => {
  it("shows its version, its lines with their marks and checks, and names the current version in its history", () => {
    const markup = renderToStaticMarkup(
      <GoalView
        goal={GOAL}
        history={[{ ...VERSION_ONE, dod: GOAL.dod, version: 2 }, VERSION_ONE]}
      />,
    );
    expect(markup).toContain("Goal · version 2</p>");
    expect(markup).toContain("[x]");
    expect(markup).toContain("[ ]");
    expect(markup).toContain('<code class="code-pill">pnpm test</code>');
    expect(markup).toContain("History (2 versions)");
    expect(markup).toMatch(/data-current="true"><p>Version 2 · current/u);
    expect(markup).toContain('data-current="false"><p>Version 1<');
    expect(markup).toContain("actor_session_parent");
  });

  it("names a state other than active", () => {
    const markup = renderToStaticMarkup(
      <GoalView goal={{ ...GOAL, state: "blocked" }} history={[]} />,
    );
    expect(markup).toContain(" · blocked");
    expect(markup).not.toContain("History");
  });

  it("edits the text and each line with its check, and shows the problem", () => {
    const markup = renderToStaticMarkup(
      <GoalFields
        disabled={false}
        draft={{
          dod: [{ check: "pnpm test", text: "Tests pass." }],
          text: "Ship.",
        }}
        onChange={ignore}
        problem="Write the line each check proves."
      />,
    );
    expect(markup).toContain('aria-label="Line 1"');
    expect(markup).toContain('value="pnpm test"');
    expect(markup).toContain('aria-label="Remove line 1"');
    expect(markup).toContain("Add a definition-of-done line");
    expect(markup).toContain("Write the line each check proves.");
  });
});
