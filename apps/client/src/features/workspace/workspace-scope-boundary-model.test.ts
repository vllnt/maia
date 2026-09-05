import assert from "node:assert/strict";
import test from "node:test";

import { WorkspaceScopeError } from "@maiaos/client-core/workspace-scope";

import {
  isCurrentWorkspaceScopeLoad,
  projectWorkspaceScopeFailure,
} from "./workspace-scope-boundary-model.ts";

void test("workspace hydration generation rejects stale completions", () => {
  assert.equal(isCurrentWorkspaceScopeLoad(3, 3), true);
  assert.equal(isCurrentWorkspaceScopeLoad(4, 3), false);
});

void test("only an explicit unavailable authority degrades to proposal mode", () => {
  assert.deepEqual(
    projectWorkspaceScopeFailure(
      new WorkspaceScopeError({
        message: "Workspace context is unavailable.",
        operation: "workspace.context.show",
        reason: "unavailable",
      }),
    ),
    { kind: "unavailable" },
  );
  assert.deepEqual(
    projectWorkspaceScopeFailure(
      new WorkspaceScopeError({
        message: "Workspace context timed out.",
        operation: "workspace.context.show",
        reason: "timed_out",
      }),
    ),
    { kind: "error" },
  );
  assert.deepEqual(projectWorkspaceScopeFailure(new Error("unknown")), {
    kind: "error",
  });
});
