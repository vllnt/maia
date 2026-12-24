import { afterEach, describe, expect, it } from "vitest";

import { removeRoot } from "../testing/fixture.js";

import { derivedCommandId } from "./context.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map(removeRoot));
});

describe("coding Session worktree policy", () => {
  it("derives the same short command identifier for a retry", () => {
    const first = derivedCommandId("command_worktree", "command_create");
    expect(first).toBe(derivedCommandId("command_worktree", "command_create"));
    expect(first).not.toBe(derivedCommandId("command_worktree", "command_x"));
    expect(first).toMatch(/^command_worktree_[a-f0-9]{40}$/u);
  });
});
