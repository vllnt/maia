import {
  link,
  mkdir,
  mkdtemp,
  rm,
  symlink,
  truncate,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type * as ClaudeSdk from "@anthropic-ai/claude-agent-sdk";
import { listSessions } from "@anthropic-ai/claude-agent-sdk";
import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { Effect, FileSystem } from "effect";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
  writeClaudePidRecord,
  writeClaudeSession,
} from "../testing/fixtures.js";

import {
  claudeConfigRoot,
  MAXIMUM_ACCOUNT_TRANSCRIPT_BYTES,
  MAXIMUM_CLAUDE_RAW_ROWS,
  MAXIMUM_CLAUDE_SESSIONS,
  readLiveClaudeSessions,
  sdkClaudeSessionStore,
} from "./claude.js";
import type { ListingWindow, Position } from "./listing/index.js";

vi.mock("@anthropic-ai/claude-agent-sdk", async (importOriginal) => {
  const actual = await importOriginal<typeof ClaudeSdk>();
  return { ...actual, listSessions: vi.fn(actual.listSessions) };
});

/** The `limit` and `offset` of each SDK listing call since the last reset. */
const listingCalls = () =>
  vi
    .mocked(listSessions)
    .mock.calls.map(([options]) => [options?.limit, options?.offset]);

/** The user's own Claude Code folder. */
const own = { kind: "system-default" } as const;
const interactive = "0e1c9f7a-1b2c-4d5e-8f90-1234567890ab";
const scripted = "1e1c9f7a-1b2c-4d5e-8f90-1234567890ab";
let root = "";

const windowOf = (since: number, after?: Position): ListingWindow => ({
  ...(after === undefined ? {} : { after }),
  keyOf: (nativeId) => `claude-code\u0000${nativeId}`,
  since,
});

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
  it("lists interactive and programmatic sessions, and reads either by id", async () => {
    const { resumeAfter, sessions: listed } = await Effect.runPromise(
      sdkClaudeSessionStore.list(windowOf(0)),
    );
    expect(resumeAfter).toBeUndefined();
    expect(listed.map((session) => session.sessionId).toSorted()).toEqual(
      [interactive, scripted].toSorted(),
    );
    expect(
      listed.find((session) => session.sessionId === interactive),
    ).toMatchObject({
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

  it("bounds the rows a resume skips and ends truncated past them", async () => {
    const deep = await mkdtemp(join(tmpdir(), "maia-claude-deep-"));
    try {
      vi.stubEnv("CLAUDE_CONFIG_DIR", deep);
      const base = Date.parse("2026-10-01T12:00:00.000Z");
      await Promise.all(
        Array.from({ length: 10_000 }, (_, index) =>
          writeClaudeSession(deep, {
            cwd: "/work/app",
            modifiedAt: new Date(base - index * 1000),
            prompt: "Deep",
            sessionId: `${String(index).padStart(8, "0")}-1b2c-4d5e-8f90-1234567890ab`,
          }),
        ),
      );
      expect(MAXIMUM_CLAUDE_RAW_ROWS).toBe(10_000);
      vi.mocked(listSessions).mockClear();
      const listing = await Effect.runPromise(
        sdkClaudeSessionStore.list(
          windowOf(0, { key: "claude-code\u0000zzz", time: base - 20_000_000 }),
        ),
      );
      expect(listing.sessions).toEqual([]);
      expect(listing.resumeAfter).toEqual({ key: "", time: 0 });
      // The SDK parses every session up to offset + limit on each call, so a
      // listing that pages by offset would parse 105,000 sessions for these
      // 10,000; two calls from the top make about 10.5k parse attempts.
      expect(listingCalls()).toEqual([
        [500, undefined],
        [10_000, undefined],
      ]);
    } finally {
      vi.stubEnv("CLAUDE_CONFIG_DIR", root);
      await rm(deep, { force: true, recursive: true });
    }
  }, 60_000);

  it("splits 3,001 sessions that share one time across two reads and loses none", async () => {
    const big = await mkdtemp(join(tmpdir(), "maia-claude-big-"));
    try {
      vi.stubEnv("CLAUDE_CONFIG_DIR", big);
      const modifiedAt = new Date(Date.parse("2026-10-01T12:00:00.000Z"));
      await Promise.all(
        Array.from({ length: MAXIMUM_CLAUDE_SESSIONS + 1 }, (_, index) =>
          writeClaudeSession(big, {
            cwd: "/work/app",
            modifiedAt,
            prompt: "Many",
            sessionId: `${String(index).padStart(8, "0")}-1b2c-4d5e-8f90-1234567890ab`,
          }),
        ),
      );
      vi.mocked(listSessions).mockClear();
      const first = await Effect.runPromise(
        sdkClaudeSessionStore.list(windowOf(0)),
      );
      expect(listingCalls()).toEqual([
        [500, undefined],
        [10_000, undefined],
      ]);
      expect(first.sessions).toHaveLength(MAXIMUM_CLAUDE_SESSIONS);
      expect(first.resumeAfter?.time).toBe(modifiedAt.getTime());
      const rest = await Effect.runPromise(
        sdkClaudeSessionStore.list(windowOf(0, first.resumeAfter)),
      );
      expect(rest.resumeAfter).toBeUndefined();
      const all = [...first.sessions, ...rest.sessions].map(
        (session) => session.sessionId,
      );
      expect(rest.sessions).toHaveLength(1);
      expect(new Set(all).size).toBe(MAXIMUM_CLAUDE_SESSIONS + 1);
    } finally {
      vi.stubEnv("CLAUDE_CONFIG_DIR", root);
      await rm(big, { force: true, recursive: true });
    }
  }, 60_000);

  it("reads one bounded page of messages", async () => {
    const page = await Effect.runPromise(
      sdkClaudeSessionStore.messages(interactive, { limit: 1, offset: 1 }, own),
    );
    expect(page.map((entry) => entry.type)).toEqual(["assistant"]);
  });
});

/** The text of each person message on a page. */
const prompts = (page: readonly ClaudeSdk.SessionMessage[]) =>
  page.flatMap(({ message, type }) =>
    type === "user" ? [JSON.stringify(message)] : [],
  );

const readFrom = (
  configRoot: Parameters<typeof sdkClaudeSessionStore.messages>[2],
  sessionId = interactive,
) =>
  Effect.runPromise(
    sdkClaudeSessionStore.messages(
      sessionId,
      { limit: 10, offset: 0 },
      configRoot,
    ),
  );

/** A Maia-managed account's folder in the test's scratch directory. */
const accountOf = (name: string) => join(root, "accounts", name);

describe("a Claude Code session on a Maia-managed account", () => {
  const modifiedAt = new Date("2026-10-01T12:00:00.000Z");

  it("reads the session from the account folder it is given, never the user's own", async () => {
    const account = accountOf("claude-work");
    await writeClaudeSession(account, {
      cwd: "/work/other",
      modifiedAt,
      prompt: "From the work account",
      sessionId: interactive,
    });
    const managed = await readFrom({ kind: "maia-managed", path: account });
    const user = await readFrom(own);
    expect(prompts(managed)).toEqual([
      expect.stringContaining("From the work account"),
    ]);
    expect(prompts(user)).toEqual([
      expect.stringContaining("Fix the login bug"),
    ]);
  });

  it("finds nothing for a session the account folder does not hold", async () => {
    const account = accountOf("claude-empty");
    await mkdir(join(account, "projects", "-work-app"), { recursive: true });
    expect(await readFrom({ kind: "maia-managed", path: account })).toEqual([]);
  });

  it("follows no link out of the account folder", async () => {
    const account = accountOf("claude-linked");
    const projects = join(account, "projects");
    const userTranscript = join(
      root,
      "projects",
      "-work-app",
      `${interactive}.jsonl`,
    );
    await mkdir(join(projects, "-work-file"), { recursive: true });
    await mkdir(join(projects, "-work-hard"), { recursive: true });
    await symlink(
      join(root, "projects", "-work-app"),
      join(projects, "-work-app"),
    );
    await symlink(
      userTranscript,
      join(projects, "-work-file", `${interactive}.jsonl`),
    );
    await link(
      userTranscript,
      join(projects, "-work-hard", `${interactive}.jsonl`),
    );
    expect(await readFrom({ kind: "maia-managed", path: account })).toEqual([]);
  });

  it("skips a stray file and an empty transcript beside the real one", async () => {
    const account = accountOf("claude-stray");
    const projects = join(account, "projects");
    await writeClaudeSession(account, {
      cwd: "/work/app",
      modifiedAt,
      prompt: "Beside the strays",
      sessionId: interactive,
    });
    await writeFile(join(projects, ".DS_Store"), "x");
    await mkdir(join(projects, "-a"));
    await writeFile(join(projects, "-a", `${interactive}.jsonl`), "");
    expect(
      prompts(await readFrom({ kind: "maia-managed", path: account })),
    ).toEqual([expect.stringContaining("Beside the strays")]);
  });

  it("refuses a transcript over its bound without reading it", async () => {
    const account = accountOf("claude-large");
    const path = await writeClaudeSession(account, {
      cwd: "/work/app",
      modifiedAt,
      prompt: "Too large",
      sessionId: scripted,
    });
    await truncate(path, MAXIMUM_ACCOUNT_TRANSCRIPT_BYTES + 1);
    await expect(
      readFrom({ kind: "maia-managed", path: account }, scripted),
    ).rejects.toMatchObject({
      code: "repository_unavailable",
      message: "The Claude Code session history is larger than Maia reads.",
      retryable: false,
    });
  });
});

describe("Claude Code liveness and config root", () => {
  it("reads liveness from pid records alone", async () => {
    const live = await Effect.runPromise(
      FileSystem.FileSystem.pipe(
        Effect.flatMap((fileSystem) =>
          readLiveClaudeSessions(fileSystem, root),
        ),
        Effect.provide(NodeFileSystem.layer),
      ),
    );
    expect(live).toEqual({
      complete: true,
      live: new Set([interactive]),
      processIds: new Map([[interactive, [4242]]]),
    });
    const none = await Effect.runPromise(
      FileSystem.FileSystem.pipe(
        Effect.flatMap((fileSystem) =>
          readLiveClaudeSessions(fileSystem, join(root, "absent")),
        ),
        Effect.provide(NodeFileSystem.layer),
      ),
    );
    expect(none).toEqual({
      complete: true,
      live: new Set(),
      processIds: new Map(),
    });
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
