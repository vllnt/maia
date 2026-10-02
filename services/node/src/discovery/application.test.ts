import { writeFile } from "node:fs/promises";
import { join } from "node:path";

import { Effect } from "effect";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import type { NodeRuntimeError } from "../runtime/errors/index.js";

import { executeDiscoveryRequest } from "./application.js";
import type { DiscoveryRequest, DiscoveryResult } from "./contract.js";
import { codexThread, writeClaudeSession } from "./testing/fixtures.js";
import {
  type DiscoveryHarness,
  makeDiscoveryHarness,
} from "./testing/harness.js";

const claudeMain = "0e1c9f7a-1b2c-4d5e-8f90-1234567890ab";
const claudeWorktree = "1e1c9f7a-1b2c-4d5e-8f90-1234567890ab";
const claudeGone = "2e1c9f7a-1b2c-4d5e-8f90-1234567890ab";
const hourAgo = new Date(Date.now() - 60 * 60 * 1000);
let harness: DiscoveryHarness;

const run = (request: DiscoveryRequest, credential?: Uint8Array) =>
  Effect.runPromise(
    executeDiscoveryRequest(harness.services, request, credential),
  );

const fail = (request: DiscoveryRequest, credential?: Uint8Array) =>
  Effect.runPromise(
    Effect.flip(executeDiscoveryRequest(harness.services, request, credential)),
  );

const list = async (
  parameters: Extract<
    DiscoveryRequest,
    { method: "discovery.sessions.list" }
  >["parameters"],
) => {
  const result: DiscoveryResult = await run({
    method: "discovery.sessions.list",
    parameters,
  });
  if (result.method !== "discovery.sessions.list") throw new Error("method");
  return result;
};

beforeAll(async () => {
  harness = await makeDiscoveryHarness();
  vi.stubEnv("CLAUDE_CONFIG_DIR", harness.claudeRoot);
  await writeClaudeSession(harness.claudeRoot, {
    cwd: harness.repository,
    modifiedAt: hourAgo,
    prompt: "Secret prompt main",
    sessionId: claudeMain,
  });
  await writeClaudeSession(harness.claudeRoot, {
    cwd: harness.worktree,
    modifiedAt: new Date(hourAgo.getTime() - 1000),
    prompt: "Secret prompt worktree",
    sessionId: claudeWorktree,
  });
  await writeClaudeSession(harness.claudeRoot, {
    cwd: join(harness.root, "deleted"),
    modifiedAt: new Date(hourAgo.getTime() - 2000),
    prompt: "Secret prompt gone",
    sessionId: claudeGone,
  });
  const nowSeconds = Math.floor(hourAgo.getTime() / 1000);
  await harness.writeCodex(
    [
      codexThread({
        cwd: harness.repository,
        id: "codex_main",
        updatedAt: nowSeconds - 10,
      }),
      codexThread({
        cwd: harness.repository,
        id: "codex_worker",
        parentThreadId: "codex_main",
        updatedAt: nowSeconds - 11,
      }),
    ],
    {
      codexMain: [],
    },
  );
});

afterAll(async () => {
  vi.unstubAllEnvs();
  await harness.release();
});

describe("native session discovery", () => {
  it("lists metadata only, deduped, grouped by Git common directory", async () => {
    const result = await list({
      limit: 50,
      sources: ["claude", "codex"],
    });
    expect(result.items.map((item) => item.nativeId)).toEqual([
      claudeMain,
      claudeWorktree,
      claudeGone,
      "codex_main",
    ]);
    expect(result.items[0]).toMatchObject({
      liveness: "ended",
      livenessEvidence: "no-pid-record",
      orphaned: false,
      repository: {
        gitCommonDirectory: join(harness.repository, ".git"),
        rootPath: harness.repository,
      },
      sources: ["claude"],
    });
    expect(result.items[2]?.orphaned).toBe(true);
    expect(result.groups).toEqual([
      expect.objectContaining({
        kind: "repository",
        repository: {
          gitCommonDirectory: join(harness.repository, ".git"),
          rootPath: harness.repository,
        },
        sessionCount: 3,
      }),
      expect.objectContaining({ kind: "orphaned", sessionCount: 1 }),
    ]);
    expect(result.summary).toMatchObject({
      excluded: { subagent: 1 },
      orphaned: 1,
      total: 4,
    });
    expect(JSON.stringify(result)).not.toMatch(/Secret/u);
  });

  it("returns content fields on request and pages without overlap", async () => {
    const first = await list({
      includeContentFields: true,
      limit: 2,
      sources: ["claude"],
    });
    expect(first.items[0]?.content).toEqual({
      firstPrompt: "Secret prompt main",
    });
    expect(first.nextCursor).toBeDefined();
    const second = await list({
      cursor: first.nextCursor,
      limit: 2,
      sources: ["claude"],
    });
    expect(second.items.map((item) => item.nativeId)).toEqual([claudeGone]);
    expect(second.nextCursor).toBeUndefined();
  });

  it("keeps sessions under the requested roots", async () => {
    const result = await list({
      limit: 50,
      roots: [harness.worktree],
      sources: ["claude"],
    });
    expect(result.items.map((item) => item.nativeId)).toEqual([claudeWorktree]);
    expect(result.summary.excluded.outsideRoots).toBe(2);
  });

  it("reads bounded history and refuses Maia-launched workers", async () => {
    const history = await run({
      method: "session.history.read",
      parameters: {
        limit: 10,
        target: {
          executor: "claude-code",
          kind: "native",
          nativeId: claudeMain,
        },
      },
    });
    expect(history).toMatchObject({
      messages: [
        { index: 0, role: "user", text: "Secret prompt main" },
        {
          index: 1,
          role: "assistant",
          text: "Looking.\n[tool calls: Bash]",
        },
      ],
      method: "session.history.read",
    });
    const refused: NodeRuntimeError = await fail(
      {
        method: "session.history.read",
        parameters: {
          limit: 10,
          target: {
            executor: "claude-code",
            kind: "native",
            nativeId: claudeMain,
          },
        },
      },
      new Uint8Array([1, 2, 3]),
    );
    expect(refused.code).toBe("authentication_failed");
  });

  it("reports a store it cannot read and keeps the other sources", async () => {
    const codexData = join(harness.root, "codex.json");
    await writeFile(codexData, "{");
    try {
      const result = await list({ limit: 50, sources: ["claude", "codex"] });
      expect(result.sourceErrors).toEqual([
        expect.objectContaining({
          code: "source_unavailable",
          source: "codex",
        }),
      ]);
      expect(result.items).toHaveLength(3);
    } finally {
      await harness.writeCodex([]);
    }
  });
});
