import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  type ExtensionAPI,
  type ExtensionContext,
  SessionManager,
  type ToolDefinition,
} from "@earendil-works/pi-coding-agent";

import { makeGoalExtension } from "./goal/index.js";
import { makeTasksExtension } from "./tasks/index.js";

const captureTool = (factory: (pi: ExtensionAPI) => void): ToolDefinition => {
  let definition: ToolDefinition | undefined;
  factory({
    registerTool: (tool: ToolDefinition) => {
      definition = tool;
    },
  } as unknown as ExtensionAPI);
  if (definition === undefined) throw new Error("The tool was not registered.");
  return definition;
};

const context = (cwd: string, sessionManager: SessionManager) =>
  ({ cwd, sessionManager }) as unknown as ExtensionContext;

void test("task persists session-scoped create and update operations", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "maia-task-tool-"));
  const manager = SessionManager.inMemory();
  try {
    const stateRoot = join(cwd, ".maia", "state");
    const tool = captureTool(makeTasksExtension(stateRoot));
    await tool.execute(
      "create",
      { action: "create", subject: "Verify the harness" },
      undefined,
      undefined,
      context(cwd, manager),
    );
    await tool.execute(
      "update",
      { action: "update", status: "completed", taskId: "1" },
      undefined,
      undefined,
      context(cwd, manager),
    );
    const path = join(
      stateRoot,
      "sessions",
      manager.getSessionId(),
      "tasks.json",
    );
    const ledger: unknown = JSON.parse(await readFile(path, "utf8"));
    assert.equal(Reflect.get(ledger as object, "protocolVersion"), 2);
    const tasks = Reflect.get(ledger as object, "tasks") as readonly object[];
    assert.equal(Reflect.get(tasks[0], "status"), "completed");
  } finally {
    await rm(cwd, { force: true, recursive: true });
  }
});

void test("durable work tools survive a new Pi session instance", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "maia-durable-tools-"));
  try {
    const stateRoot = join(cwd, ".maia", "state");
    const first = SessionManager.inMemory();
    const task = captureTool(makeTasksExtension(stateRoot, "maia-session-1"));
    const goal = captureTool(makeGoalExtension(stateRoot, "maia-session-1"));
    await task.execute(
      "create",
      { action: "create", subject: "Durable task" },
      undefined,
      undefined,
      context(cwd, first),
    );
    await goal.execute(
      "rewrite",
      { action: "rewrite", objective: "Durable goal" },
      undefined,
      undefined,
      context(cwd, first),
    );
    const recovered = SessionManager.inMemory();
    const recoveredGoal = captureTool(
      makeGoalExtension(stateRoot, "maia-session-1"),
    );
    const result = await recoveredGoal.execute(
      "status",
      { action: "status" },
      undefined,
      undefined,
      context(cwd, recovered),
    );
    const text = result.content[0];
    if (text?.type !== "text") throw new Error("Expected a text result.");
    assert.match(text.text, /Durable goal/u);
    assert.match(
      await readFile(
        join(stateRoot, "sessions", "maia-session-1", "tasks.json"),
        "utf8",
      ),
      /Durable task/u,
    );
  } finally {
    await rm(cwd, { force: true, recursive: true });
  }
});
