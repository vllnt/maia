import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { SessionManager } from "@earendil-works/pi-coding-agent";

import { withAgentTool } from "../../testing/agent-tool.js";

void test("task persists session-scoped create and update operations", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "maia-task-tool-"));
  const manager = SessionManager.inMemory();
  try {
    const stateRoot = join(cwd, ".maia", "state");
    await withAgentTool(
      "task",
      { cwd, sessionManager: manager },
      async (tool) => {
        await tool("create", {
          action: "create",
          subject: "Verify the harness",
        });
        await tool("update", {
          action: "update",
          status: "completed",
          taskId: "1",
        });
      },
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
    const session = { cwd, durableSessionId: "maia-session-1" };
    await withAgentTool(
      "task",
      { ...session, sessionManager: SessionManager.inMemory() },
      (task) => task("create", { action: "create", subject: "Durable task" }),
    );
    const result = await withAgentTool(
      "task",
      { ...session, sessionManager: SessionManager.inMemory() },
      (recoveredTask) => recoveredTask("list", { action: "list" }),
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
