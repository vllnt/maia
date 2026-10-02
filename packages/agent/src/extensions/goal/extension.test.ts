import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  type ExtensionAPI,
  type ExtensionToolContext,
  SessionManager,
  type ToolDefinition,
} from "@earendil-works/pi-coding-agent";

import { makeGoalExtension } from "./extension.js";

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

const resultText = (result: Awaited<ReturnType<ToolDefinition["execute"]>>) => {
  const text = result.content[0];
  if (text?.type !== "text") throw new Error("Expected a text result.");
  return text.text;
};

void test("goal survives a new Pi session instance", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "maia-durable-goal-"));
  try {
    const stateRoot = join(cwd, ".maia", "state");
    const goal = captureTool(makeGoalExtension(stateRoot, "maia-session-1"));
    await goal.execute(
      "rewrite",
      { action: "rewrite", objective: "Durable goal" },
      undefined,
      undefined,
      context(cwd, SessionManager.inMemory()),
    );
    const recoveredGoal = captureTool(
      makeGoalExtension(stateRoot, "maia-session-1"),
    );
    const result = await recoveredGoal.execute(
      "status",
      { action: "status" },
      undefined,
      undefined,
      context(cwd, SessionManager.inMemory()),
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
    const goal = captureTool(makeGoalExtension(join(cwd, ".maia", "state")));
    const initial = await goal.execute(
      "status",
      { action: "status" },
      undefined,
      undefined,
      context(cwd, manager),
    );
    assert.deepEqual(JSON.parse(resultText(initial)), { status: "none" });
    await assert.rejects(
      goal.execute(
        "update",
        { action: "update", next: "Too early" },
        undefined,
        undefined,
        context(cwd, manager),
      ),
      /No session goal exists/u,
    );
    await goal.execute(
      "rewrite",
      { action: "rewrite", objective: "Ship the slice" },
      undefined,
      undefined,
      context(cwd, manager),
    );
    const completed = await goal.execute(
      "done",
      { action: "done" },
      undefined,
      undefined,
      context(cwd, manager),
    );
    assert.equal(
      Reflect.get(completed.details as object, "status"),
      "completed",
    );
    assert.equal(Reflect.get(completed.details as object, "revision"), 2);
    await assert.rejects(
      goal.execute(
        "update",
        { action: "update", next: "Reopen" },
        undefined,
        undefined,
        context(cwd, manager),
      ),
      /The session goal is terminal/u,
    );
  } finally {
    await rm(cwd, { force: true, recursive: true });
  }
});
