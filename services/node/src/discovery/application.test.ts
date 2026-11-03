import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { Effect } from "effect";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import type { NodeRuntimeError } from "../runtime/errors/index.js";

import { executeDiscoveryRequest } from "./application.js";
import type { DiscoveryRequest, DiscoveryResult } from "./contract.js";
import {
  codexThread,
  writeClaudePidRecord,
  writeClaudeSession,
  writeOpenFile,
  writeProcess,
} from "./testing/fixtures.js";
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

const rollout = (id: string) =>
  `/home/user/.codex/sessions/2026/10/01/rollout-2026-10-01T12-00-00-${id}.jsonl`;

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

  it("filters by adoption and by a running process", async () => {
    const notAdopted = await list({
      adopted: "none",
      limit: 50,
      sources: ["claude"],
    });
    expect(notAdopted.items).toHaveLength(3);
    const adopted = await list({
      adopted: "only",
      limit: 50,
      sources: ["claude"],
    });
    expect(adopted.items).toEqual([]);
    const running = await list({
      limit: 50,
      observed: "running",
      sources: ["claude"],
    });
    expect(running.items).toEqual([]);
  });

  it("lists a session as running when its pid record names a live Claude Code process", async () => {
    await writeClaudePidRecord(harness.claudeRoot, 4242, claudeWorktree);
    await writeProcess(harness.processRoot, 4242, ["claude", "--model", "x"]);
    try {
      const running = await list({
        adopted: "none",
        limit: 50,
        observed: "running",
        sources: ["claude"],
      });
      expect(running.items).toEqual([
        expect.objectContaining({
          liveness: "live",
          livenessEvidence: "pid-record",
          nativeId: claudeWorktree,
          observed: "running",
        }),
      ]);
      const adopted = await list({
        adopted: "only",
        limit: 50,
        observed: "running",
        sources: ["claude"],
      });
      expect(adopted.items).toEqual([]);
    } finally {
      await rm(join(harness.claudeRoot, "sessions"), {
        force: true,
        recursive: true,
      });
      await rm(join(harness.processRoot, "4242"), {
        force: true,
        recursive: true,
      });
    }
  });

  it("keeps a stale pid record live for adoption but not running", async () => {
    await writeClaudePidRecord(harness.claudeRoot, 4343, claudeWorktree);
    await writeProcess(harness.processRoot, 4343, ["vim", "claude"]);
    try {
      const all = await list({ limit: 50, sources: ["claude"] });
      expect(
        all.items.find((item) => item.nativeId === claudeWorktree),
      ).toMatchObject({ liveness: "live", observed: "not-running" });
      const running = await list({
        limit: 50,
        observed: "running",
        sources: ["claude"],
      });
      expect(running.items).toEqual([]);
    } finally {
      await rm(join(harness.claudeRoot, "sessions"), {
        force: true,
        recursive: true,
      });
      await rm(join(harness.processRoot, "4343"), {
        force: true,
        recursive: true,
      });
    }
  });

  it("reports unknown, not not-running, when a process could not be read", async () => {
    await writeClaudePidRecord(harness.claudeRoot, 4545, claudeWorktree);
    await mkdir(join(harness.processRoot, "4546", "cmdline"), {
      recursive: true,
    });
    try {
      const all = await list({ limit: 50, sources: ["claude"] });
      expect(
        all.items.find((item) => item.nativeId === claudeWorktree),
      ).toMatchObject({ liveness: "live", observed: "unknown" });
    } finally {
      await rm(join(harness.claudeRoot, "sessions"), {
        force: true,
        recursive: true,
      });
      await rm(join(harness.processRoot, "4546"), {
        force: true,
        recursive: true,
      });
    }
  });

  it("ties a Codex thread to a process by its open rollout file or its resume argument, else it stays unknown", async () => {
    const runningIds = async () => {
      const result = await list({
        limit: 50,
        observed: "running",
        sources: ["codex"],
      });
      return result.items.map((item) => item.nativeId);
    };
    const forget = (...pids: number[]) =>
      Promise.all(
        pids.map((pid) =>
          rm(join(harness.processRoot, String(pid)), {
            force: true,
            recursive: true,
          }),
        ),
      );
    await writeProcess(harness.processRoot, 4445, [
      "codex",
      "exec",
      "summarize codex_main",
    ]);
    await writeProcess(harness.processRoot, 4447, ["tail", "-f"]);
    await writeOpenFile(harness.processRoot, 4447, rollout("codex_main"));
    try {
      expect(await runningIds()).toEqual([]);
      await writeProcess(harness.processRoot, 4444, [
        "node",
        "--no-warnings",
        "/usr/local/bin/codex",
        "resume",
        "codex_main",
      ]);
      expect(await runningIds()).toEqual(["codex_main"]);
      await forget(4444);
      await writeProcess(harness.processRoot, 4446, ["codex"]);
      await writeOpenFile(harness.processRoot, 4446, "/dev/null");
      await writeOpenFile(harness.processRoot, 4446, rollout("codex_main"));
      expect(await runningIds()).toEqual(["codex_main"]);
    } finally {
      await forget(4444, 4445, 4446, 4447);
    }
    expect(await runningIds()).toEqual([]);
    const unknown = await list({ limit: 50, sources: ["codex"] });
    expect(unknown.items.map((item) => item.observed)).toEqual(["unknown"]);
  });

  it("reports no truncated store when every listing finished", async () => {
    const result = await list({ limit: 50, sources: ["claude", "codex"] });
    expect(result.truncatedSources).toEqual([]);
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
