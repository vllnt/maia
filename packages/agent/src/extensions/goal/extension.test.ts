import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  SessionManager,
  type ToolDefinition,
} from "@earendil-works/pi-coding-agent";

import { type ToolCall, withAgentTool } from "../../testing/agent-tool.js";

const resultText = (result: Awaited<ReturnType<ToolDefinition["execute"]>>) => {
  const text = result.content[0];
  if (text?.type !== "text") throw new Error("Expected a text result.");
  return text.text;
};

void test("goal survives a new Pi session instance", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "maia-durable-goal-"));
  try {
    const session = {
      cwd,
      durableSessionId: "maia-session-1",
      sessionManager: SessionManager.inMemory(),
    };
    await withAgentTool("goal", session, (goal) =>
      goal("rewrite", { action: "rewrite", objective: "Durable goal" }),
    );
    const result = await withAgentTool(
      "goal",
      { ...session, sessionManager: SessionManager.inMemory() },
      (recoveredGoal) => recoveredGoal("status", { action: "status" }),
    );
    assert.match(resultText(result), /Durable goal/u);
  } finally {
    await rm(cwd, { force: true, recursive: true });
  }
});

void test("goal reports none before a rewrite and rejects mutations after completion", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "maia-goal-lifecycle-"));
  const manager = SessionManager.inMemory();
  try {
    await withAgentTool(
      "goal",
      { cwd, sessionManager: manager },
      async (goal: ToolCall) => {
        const initial = await goal("status", { action: "status" });
        assert.deepEqual(JSON.parse(resultText(initial)), { status: "none" });
        await assert.rejects(
          goal("update", { action: "update", next: "Too early" }),
          /No session goal exists/u,
        );
        await goal("rewrite", {
          action: "rewrite",
          objective: "Ship the slice",
        });
        const completed = await goal("done", { action: "done" });
        assert.equal(
          Reflect.get(completed.details as object, "status"),
          "completed",
        );
        assert.equal(Reflect.get(completed.details as object, "revision"), 2);
        await assert.rejects(
          goal("update", { action: "update", next: "Reopen" }),
          /The session goal is terminal/u,
        );
      },
    );
  } finally {
    await rm(cwd, { force: true, recursive: true });
  }
});
