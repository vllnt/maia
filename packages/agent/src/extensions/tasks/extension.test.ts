import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  type ExtensionAPI,
  type ExtensionToolContext,
  SessionManager,
  type ToolDefinition,
} from "@earendil-works/pi-coding-agent";

import { makeTasksExtension } from "./extension.js";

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
  ({ cwd, sessionManager }) as unknown as ExtensionToolContext;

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
    const [task] = Reflect.get(ledger as object, "tasks") as readonly object[];
    assert.ok(task);
    assert.equal(Reflect.get(task, "status"), "completed");
  } finally {
    await rm(cwd, { force: true, recursive: true });
  }
});

void test("task ledger survives a new Pi session instance", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "maia-durable-tasks-"));
  try {
    const stateRoot = join(cwd, ".maia", "state");
    const first = SessionManager.inMemory();
    const task = captureTool(makeTasksExtension(stateRoot, "maia-session-1"));
    await task.execute(
      "create",
      { action: "create", subject: "Durable task" },
      undefined,
      undefined,
      context(cwd, first),
    );
    const recovered = SessionManager.inMemory();
    const recoveredTask = captureTool(
      makeTasksExtension(stateRoot, "maia-session-1"),
    );
    const result = await recoveredTask.execute(
      "list",
      { action: "list" },
      undefined,
      undefined,
      context(cwd, recovered),
    );
    const text = result.content[0];
    if (text?.type !== "text") throw new Error("Expected a text result.");
    assert.match(text.text, /Durable task/u);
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
