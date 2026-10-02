import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  type AgentSession,
  SessionManager,
} from "@earendil-works/pi-coding-agent";

import { createMaiaAgentSession } from "./runtime.js";

type KernelFixture = {
  readonly root: string;
  readonly session: AgentSession;
};

const withKernel = async (
  options: {
    readonly durableSessionId?: string;
  },
  run: (fixture: KernelFixture) => Promise<void>,
) => {
  const root = await mkdtemp(join(tmpdir(), "maia-kernel-"));
  try {
    const { session } = await createMaiaAgentSession({
      agentDirectory: join(root, "agent"),
      cwd: root,
      noExtensions: true,
      sessionManager: SessionManager.inMemory(root),
      ...options,
    });
    try {
      await session.bindExtensions({});
      await run({ root, session });
    } finally {
      session.dispose();
    }
  } finally {
    await rm(root, { force: true, recursive: true });
  }
};

const toolCall = (fixture: KernelFixture, toolName: string, input: object) =>
  fixture.session.extensionRunner.emitToolCall({
    input,
    toolCallId: "call",
    toolName,
    type: "tool_call",
  } as Parameters<AgentSession["extensionRunner"]["emitToolCall"]>[0]);

void test("blocks protected-root deletion from tools and user bash", async () => {
  await withKernel({}, async (fixture) => {
    assert.deepEqual(
      await toolCall(fixture, "bash", { command: "cd / && rm -rf ." }),
      {
        block: true,
        reason:
          "Maia blocked recursive deletion of a protected system or home root.",
      },
    );
    const process = await toolCall(fixture, "process", {
      action: "start",
      command: "env -C / rm -rf .",
    });
    assert.equal(process?.block, true);
    assert.equal(
      await toolCall(fixture, "bash", { command: "rm -rf ./dist" }),
      undefined,
    );
    const userBash = await fixture.session.extensionRunner.emitUserBash({
      command: "sudo sh -c 'find / -delete'",
      cwd: fixture.root,
      excludeFromContext: false,
      type: "user_bash",
    });
    assert.equal(userBash?.result?.exitCode, 126);
  });
});

void test("bounds find and grep before they run", async () => {
  await withKernel({}, async (fixture) => {
    const find = { pattern: "**/*.ts" };
    assert.equal(await toolCall(fixture, "find", find), undefined);
    assert.equal(Reflect.get(find, "limit"), 80);
    const scoped = { limit: 150, path: "src", pattern: "needle" };
    assert.equal(await toolCall(fixture, "grep", scoped), undefined);
    assert.equal(scoped.limit, 150);
    const unscoped = await toolCall(fixture, "grep", {
      limit: 150,
      pattern: "needle",
    });
    assert.match(unscoped?.reason ?? "", /needs a path or glob/u);
    const oversized = await toolCall(fixture, "grep", {
      limit: 500,
      path: "src",
      pattern: "x",
    });
    assert.equal(oversized?.block, true);
  });
});
