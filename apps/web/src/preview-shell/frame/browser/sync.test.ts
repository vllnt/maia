import { describe, expect, it } from "vitest";

import { syncStepOf } from "./sync";

const both = (dock: boolean, pane: boolean) => ({ dock, pane });
/** The group has not reported a layout yet. */
const unreported = (dock: boolean) => ({ dock });

describe("syncStepOf", () => {
  it("does nothing while the dock and the pane agree", () => {
    expect(syncStepOf(undefined, both(true, true))).toBeUndefined();
    expect(syncStepOf(both(true, true), both(false, false))).toBeUndefined();
  });

  it("moves the pane when the dock changed", () => {
    expect(syncStepOf(both(true, true), both(false, true))).toBe(
      "collapse-pane",
    );
    expect(syncStepOf(both(false, false), both(true, false))).toBe(
      "expand-pane",
    );
  });

  it("moves the dock when a drag collapsed or reopened the pane", () => {
    expect(syncStepOf(both(true, true), both(true, false))).toBe("fold-dock");
    expect(syncStepOf(both(false, false), both(false, true))).toBe(
      "unfold-dock",
    );
  });

  it("waits until the group has reported its first layout", () => {
    expect(syncStepOf(undefined, unreported(true))).toBeUndefined();
    expect(syncStepOf(unreported(false), unreported(true))).toBeUndefined();
  });

  it("follows the dock when the group's first report disagrees, never folding a stored open dock", () => {
    // Reload with a stored open bottom dock: the group reports its default (folded) size first.
    expect(syncStepOf(unreported(true), both(true, false))).toBe("expand-pane");
    expect(syncStepOf(unreported(false), both(false, true))).toBe(
      "collapse-pane",
    );
  });

  it("follows the dock on the first render", () => {
    expect(syncStepOf(undefined, both(true, false))).toBe("expand-pane");
    expect(syncStepOf(undefined, both(false, true))).toBe("collapse-pane");
  });
});
