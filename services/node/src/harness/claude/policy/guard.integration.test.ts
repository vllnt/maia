import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, describe, expect, it } from "vitest";

import {
  sessionCredentialFile,
  sessionCredentialRoot,
} from "../../../session-credential/index.js";

import { guardToolUse } from "./guard.js";

/** A folder on disk with a worktree, its Git metadata and links in and out of it. */
const root = realpathSync(mkdtempSync(join(tmpdir(), "maia-policy-")));

afterAll(() => {
  rmSync(root, { force: true, recursive: true });
});

const worktree = join(root, "repo");

[
  "elsewhere",
  "repo/.git/refs",
  "repo/docs",
  "repo/src",
  "repo/sub/deeper",
].forEach((folder) => mkdirSync(join(root, folder), { recursive: true }));

(
  [
    ["repo/escape", join(root, "elsewhere")],
    ["repo/gitlink", join(worktree, ".git")],
    ["repo/refs", ".git/refs"],
    ["repo/sub/leak", join(root, "secret")],
    ["alias", worktree],
  ] as const
).forEach(([path, target]) => {
  symlinkSync(target, join(root, path));
});

/** Claude's Read input names its path `file_path`. */
const read = (path: unknown) => Object.fromEntries([["file_path", path]]);

const write = (path: unknown) =>
  Object.fromEntries([
    ["content", "x"],
    ["file_path", path],
  ]);

it("admits only explicitly configured worker MCP tool names, never other servers or approvals", () => {
  const base = {
    access: "write" as const,
    mcpTools: ["mcp__maia_worker__context_show"],
    toolInput: {},
    worktree: "/worktree",
  };
  expect(
    guardToolUse({ ...base, tool: "mcp__maia_worker__context_show" }).allowed,
  ).toBe(true);
  [
    "mcp__maia_worker__approval_respond",
    "mcp__other__context_show",
    "mcp__maia_worker__session_create",
  ].forEach((tool) => {
    expect(guardToolUse({ ...base, tool }).allowed).toBe(false);
  });
  expect(
    guardToolUse({
      ...base,
      mcpTools: [],
      tool: "mcp__maia_worker__context_show",
    }).allowed,
  ).toBe(false);
  expect(
    guardToolUse({
      ...base,
      access: "read",
      tool: "mcp__maia_worker__context_show",
    }).allowed,
  ).toBe(true);
});

it("admits ToolSearch only beside Maia's worker MCP tools, so Claude fetches a group it loaded in the same turn", () => {
  const base = {
    mcpTools: ["mcp__maia_worker__session_tools_show"],
    tool: "ToolSearch",
    toolInput: { query: "select:mcp__maia_worker__browser_open" },
    worktree: "/worktree",
  };
  expect(
    [
      guardToolUse({ ...base, access: "write" }),
      guardToolUse({ ...base, access: "read" }),
      guardToolUse({ ...base, access: "write", mcpTools: [] }),
    ].map(({ allowed }) => allowed),
  ).toEqual([true, true, false]);
});

describe("Claude worker guard with the Node's read denials", () => {
  const runtime = join(root, "run", "maia", "abc");
  const auth = join(root, "home", ".maia", "auth.json");
  mkdirSync(runtime, { recursive: true });
  mkdirSync(join(worktree, "link"));
  symlinkSync(auth, join(worktree, "link-auth"));
  symlinkSync(runtime, join(worktree, "link-runtime"));
  const guarded = (tool: string, toolInput: unknown) =>
    guardToolUse({
      access: "write",
      readDenials: [runtime, auth],
      tool,
      toolInput,
      worktree,
    });
  const NODE_PRIVATE = {
    allowed: false,
    reason: "The path belongs to the Maia Node; no Session reads it.",
  };

  it("refuses a read that reaches them, named or through a link, and asks no person", () => {
    [
      guarded("Read", read(`${runtime}/auth.token`)),
      guarded("Read", read(auth)),
      guarded("Read", read("link-auth")),
      guarded("Read", read("link-runtime/auth.token")),
      guarded("Grep", { path: "link-runtime", pattern: "x" }),
      guarded("Glob", { path: runtime, pattern: "*" }),
      // A search from above a denial would reach into it.
      guarded("Grep", { path: join(root, "run"), pattern: "x" }),
      guarded("Glob", { path: "/", pattern: "**/auth.json" }),
    ].forEach((decision) => {
      expect(decision).toEqual(NODE_PRIVATE);
    });
  });

  it("asks the identity check where the path lies, and refuses what it finds denied or cannot locate", () => {
    const asked: string[] = [];
    const decide = (reach: "clear" | "denied" | "unresolved") =>
      guardToolUse({
        access: "write",
        denialReach: (location, denials) => {
          asked.push(`${location.existing} ${denials.join(",")}`);
          return reach;
        },
        readDenials: [runtime],
        tool: "Read",
        toolInput: read("link/../notes.md"),
        worktree,
      });
    expect([decide("clear"), decide("denied"), decide("unresolved")]).toEqual([
      { allowed: true },
      NODE_PRIVATE,
      {
        allowed: false,
        reason:
          "Maia cannot tell where the path lies, so no Session reaches it.",
      },
    ]);
    expect(asked[0]).toBe(`${worktree} ${runtime}`);
  });

  it("refuses another Session's credential file under the denied root and asks no person", () => {
    const state = join(root, "state", "abc");
    expect(
      guardToolUse({
        access: "read",
        readDenials: [sessionCredentialRoot(state)],
        tool: "Read",
        toolInput: read(sessionCredentialFile(state, "session-other")),
        worktree,
      }),
    ).toEqual(NODE_PRIVATE);
  });

  it("still lets a person decide other paths outside the worktree", () => {
    expect(guarded("Read", read(join(root, "hosts")))).toEqual({
      allowed: false,
      outsideAt: join(root, "hosts"),
      reason: "The path is outside the Session worktree.",
    });
  });

  it("refuses an edit under /sys and asks no person", () => {
    const KERNEL = {
      allowed: false,
      reason: "Files under /sys belong to the kernel; no Session edits them.",
    };
    expect(guarded("Write", write("/sys/fs/cgroup/tree/pids.max"))).toEqual(
      KERNEL,
    );
    // Reading /sys stays a person's call, as under Landlock.
    expect(guarded("Read", read("/sys/fs/cgroup/tree/pids.max"))).toMatchObject(
      { outsideAt: "/sys/fs/cgroup/tree/pids.max" },
    );
  });

  it.runIf(process.platform === "linux")(
    "refuses an edit under /sys through a link, before or after a `..`",
    () => {
      symlinkSync("/sys/fs", join(worktree, "link-sys"));
      expect([
        guarded("Edit", write("link-sys/x")),
        guarded("Edit", write("link-sys/../x")),
      ]).toEqual([
        {
          allowed: false,
          reason:
            "Files under /sys belong to the kernel; no Session edits them.",
        },
        {
          allowed: false,
          reason:
            "Files under /sys belong to the kernel; no Session edits them.",
        },
      ]);
    },
  );

  it("takes only a whole `..` as a step up, so `..canary` lies where it is named", () => {
    expect(guarded("Read", read(`${runtime}/..canary`))).toEqual(NODE_PRIVATE);
    expect(guarded("Write", write("/sys/..canary"))).toEqual({
      allowed: false,
      reason: "Files under /sys belong to the kernel; no Session edits them.",
    });
    expect(guarded("Read", read("..canary"))).toEqual({ allowed: true });
  });
});

describe("Claude worker guard with a start folder below the worktree", () => {
  const sub = join(worktree, "sub");
  const guarded = (path: string, cwd?: string) =>
    guardToolUse({
      access: "write",
      ...(cwd === undefined ? {} : { cwd }),
      launchDirectory: sub,
      readDenials: [join(sub, "state")],
      tool: "Read",
      toolInput: read(path),
      worktree,
    });
  const NODE_PRIVATE = {
    allowed: false,
    reason: "The path belongs to the Maia Node; no Session reads it.",
  };

  it("reads a relative path from Claude's working folder, as Claude opens it", () => {
    expect([
      guarded("state/node.sqlite"),
      guarded("state/node.sqlite", sub),
      guarded("../state/node.sqlite", join(sub, "deeper")),
    ]).toEqual([NODE_PRIVATE, NODE_PRIVATE, NODE_PRIVATE]);
    expect(guarded("leak", sub)).toMatchObject({
      allowed: false,
      outsideAt: join(root, "secret"),
    });
    expect(guarded("notes.md", join(sub, "deeper"))).toEqual({
      allowed: true,
    });
  });

  it("refuses a relative path when Claude's working folder lies outside the worktree", () => {
    expect(guarded("notes.md", join(root, "other"))).toEqual({
      allowed: false,
      reason: "Maia cannot tell where the path lies, so no Session reaches it.",
    });
  });
});
