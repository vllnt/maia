import { describe, expect, it } from "vitest";

import { PREVIEW_DATA } from "../testing/workspace";

import { PANE_INFO, statusWidthOf, tabStatusOf } from "./catalog";
import { PANE_KINDS } from "./layout";

const TOOLS =
  PREVIEW_DATA.panelTools ?? expect.fail("The sample serves the panel tools.");

describe("PANE_INFO", () => {
  it("names every pane", () => {
    expect(Object.keys(PANE_INFO).toSorted()).toEqual(PANE_KINDS.toSorted());
  });
});

describe("tabStatusOf", () => {
  it("gives Changes its counts, Pull request its state and Checks the newest run", () => {
    expect(tabStatusOf("changes", TOOLS)).toEqual({
      kind: "counts",
      minus: 4,
      plus: 16,
    });
    expect(tabStatusOf("pullRequest", TOOLS)).toEqual({
      kind: "state",
      label: "Open",
    });
    expect(tabStatusOf("checks", TOOLS)).toEqual({
      kind: "dot",
      status: "failed",
    });
  });

  it("gives no status without data or for other panes", () => {
    const empty = { ...TOOLS, changes: [], runs: [] };
    expect(tabStatusOf("changes", empty)).toBeUndefined();
    expect(tabStatusOf("checks", empty)).toBeUndefined();
    const { pullRequest, ...withoutPullRequest } = TOOLS;
    expect(pullRequest).toBeDefined();
    expect(tabStatusOf("pullRequest", withoutPullRequest)).toBeUndefined();
    expect(tabStatusOf("terminal", TOOLS)).toBeUndefined();
  });

  it("gives no status while the frame passes no tool data", () => {
    expect(tabStatusOf("changes")).toBeUndefined();
  });
});

describe("statusWidthOf", () => {
  it("adds room for the status", () => {
    expect(statusWidthOf()).toBe(0);
    expect(statusWidthOf({ kind: "dot", status: "passed" })).toBe(14);
    expect(statusWidthOf({ kind: "state", label: "Open" })).toBe(35);
  });
});
