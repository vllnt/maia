import assert from "node:assert/strict";
import test from "node:test";

import {
  defineWorkspaceCommands,
  maximumWorkspaceCommands,
  searchWorkspaceCommands,
  workspaceCommands,
} from "./workspace-command-registry.ts";

void test("workspace command registry is unique, bounded, and searchable", () => {
  assert.ok(workspaceCommands.length <= maximumWorkspaceCommands);
  assert.equal(
    new Set(workspaceCommands.map((command) => command.id)).size,
    workspaceCommands.length,
  );
  assert.deepEqual(
    searchWorkspaceCommands(workspaceCommands, "new shell tab").map(
      (command) => command.id,
    ),
    ["new-terminal"],
  );
  assert.deepEqual(searchWorkspaceCommands(workspaceCommands, "missing"), []);
});

void test("workspace command registration rejects duplicate and unbounded input", () => {
  const command = workspaceCommands[0];
  assert.ok(command !== undefined);
  assert.throws(
    () => defineWorkspaceCommands([command, command]),
    /must be unique/u,
  );
  assert.throws(
    () =>
      defineWorkspaceCommands(
        Array.from({ length: maximumWorkspaceCommands + 1 }, (_, index) => ({
          ...command,
          id: `command-${String(index)}`,
        })),
      ),
    /exceeds/u,
  );
});
