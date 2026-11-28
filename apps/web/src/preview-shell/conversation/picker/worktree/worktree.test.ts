import { describe, expect, it } from "vitest";

import {
  baseRefOf,
  branchNameOf,
  branchOf,
  worktreeProblem,
  worktreeRequestOf,
} from "./worktree";

describe("the new worktree's fields", () => {
  it("keeps the typed name after maia/, and an empty field lets the Node name it", () => {
    expect(branchOf("fix-login")).toBe("maia/fix-login");
    expect(branchOf("")).toBeUndefined();
    expect(branchNameOf("maia/fix-login")).toBe("fix-login");
    expect(branchNameOf()).toBe("");
    expect(baseRefOf("")).toBeUndefined();
  });

  it("follows the protocol's rules for the base and the branch", () => {
    expect(
      worktreeProblem({ baseRef: "main", branch: "maia/fix-login" }),
    ).toBeUndefined();
    expect(worktreeProblem({ baseRef: "main..dev" })).toMatch(/base/u);
    expect(worktreeProblem({ branch: "maia/has space" })).toMatch(/branch/u);
  });

  it("asks the Node for a worktree from HEAD unless the person names a base", () => {
    expect(worktreeRequestOf({})).toEqual({ baseRef: "HEAD" });
    expect(worktreeRequestOf({ baseRef: "v1.2", branch: "maia/x-1" })).toEqual({
      baseRef: "v1.2",
      branch: "maia/x-1",
    });
  });
});
