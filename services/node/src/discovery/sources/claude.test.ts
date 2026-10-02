import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { Effect, FileSystem } from "effect";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
  writeClaudePidRecord,
  writeClaudeSession,
} from "../testing/fixtures.js";

import {
  claudeConfigRoot,
  readLiveClaudeSessions,
  sdkClaudeSessionStore,
} from "./claude.js";

const interactive = "0e1c9f7a-1b2c-4d5e-8f90-1234567890ab";
const scripted = "1e1c9f7a-1b2c-4d5e-8f90-1234567890ab";
let root = "";

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "maia-claude-"));
  vi.stubEnv("CLAUDE_CONFIG_DIR", root);
  const modifiedAt = new Date("2026-10-01T12:00:00.000Z");
  await writeClaudeSession(root, {
    cwd: "/work/app",
    modifiedAt,
    prompt: "Fix the login bug",
    sessionId: interactive,
  });
  await writeClaudeSession(root, {
    cwd: "/work/app",
    entrypoint: "sdk-ts",
    modifiedAt,
    prompt: "Scripted run",
    sessionId: scripted,
  });
  await writeClaudePidRecord(root, 4242, interactive);
});

afterAll(async () => {
  vi.unstubAllEnvs();
  await rm(root, { force: true, recursive: true });
});

describe("Claude Code sessions through the Agent SDK", () => {
  it("lists interactive sessions and reads a programmatic one by id", async () => {
    const listed = await Effect.runPromise(sdkClaudeSessionStore.list);
    expect(listed.map((session) => session.sessionId)).toEqual([interactive]);
    expect(listed[0]).toMatchObject({
      cwd: "/work/app",
      lastModified: Date.parse("2026-10-01T12:00:00.000Z"),
    });
    const info = await Effect.runPromise(sdkClaudeSessionStore.info(scripted));
    expect(info?.sessionId).toBe(scripted);
    const missing = await Effect.runPromise(
      sdkClaudeSessionStore.info("2e1c9f7a-1b2c-4d5e-8f90-1234567890ab"),
    );
    expect(missing).toBeUndefined();
  });

  it("reads one bounded page of messages", async () => {
    const page = await Effect.runPromise(
      sdkClaudeSessionStore.messages(interactive, { limit: 1, offset: 1 }),
    );
    expect(page.map((entry) => entry.type)).toEqual(["assistant"]);
  });

  it("reads liveness from pid records alone", async () => {
    const live = await Effect.runPromise(
      FileSystem.FileSystem.pipe(
        Effect.flatMap((fileSystem) =>
          readLiveClaudeSessions(fileSystem, root),
        ),
        Effect.provide(NodeFileSystem.layer),
      ),
    );
    expect(live).toEqual({ complete: true, live: new Set([interactive]) });
    const none = await Effect.runPromise(
      FileSystem.FileSystem.pipe(
        Effect.flatMap((fileSystem) =>
          readLiveClaudeSessions(fileSystem, join(root, "absent")),
        ),
        Effect.provide(NodeFileSystem.layer),
      ),
    );
    expect(none).toEqual({ complete: true, live: new Set() });
  });

  it("resolves the config root the way the SDK does", () => {
    expect(
      claudeConfigRoot(
        Object.fromEntries([
          ["CLAUDE_CONFIG_DIR", "/x"],
          ["HOME", "/h"],
        ]),
      ),
    ).toBe("/x");
    expect(claudeConfigRoot(Object.fromEntries([["HOME", "/h"]]))).toBe(
      "/h/.claude",
    );
    expect(claudeConfigRoot({})).toBeUndefined();
  });
});
