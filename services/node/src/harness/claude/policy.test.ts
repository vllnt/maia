import { describe, expect, it } from "vitest";

import { editPathChain, guardToolUse } from "./policy.js";

const worktree = "/work/repo";
const links = new Map([
  ["/work/repo/docs", "/work/repo/docs"],
  ["/work/repo/escape", "/etc/passwd"],
]);
/** Claude's Read input names its path `file_path`. */
const read = (path: unknown) => Object.fromEntries([["file_path", path]]);

const decide = (tool: string, toolInput: unknown) =>
  guardToolUse({
    realpath: (path) => links.get(path),
    tool,
    toolInput,
    worktree,
  }).allowed;

describe("Claude read-only worker tool policy", () => {
  it("allows the read tools on paths inside the worktree", () => {
    expect([
      decide("Read", read("/work/repo/README.md")),
      decide("Read", read("src/index.ts")),
      decide("Grep", { pattern: "TODO" }),
      decide("Grep", { glob: "*.ts", path: "docs", pattern: "x" }),
      decide("Glob", { pattern: "**/*.md" }),
      decide("Glob", { path: "/work/repo/docs", pattern: "*.md" }),
    ]).toEqual([true, true, true, true, true, true]);
  });

  it("pins Grep and Glob without a path to the worktree", () => {
    const pinned = (tool: string, toolInput: Record<string, unknown>) =>
      guardToolUse({
        realpath: (path) => links.get(path),
        tool,
        toolInput,
        worktree,
      });
    expect(pinned("Grep", { pattern: "TODO" })).toEqual({
      allowed: true,
      updatedInput: { path: worktree, pattern: "TODO" },
    });
    expect(pinned("Glob", { pattern: "**/*.md" })).toEqual({
      allowed: true,
      updatedInput: { path: worktree, pattern: "**/*.md" },
    });
    expect(pinned("Grep", { path: "docs", pattern: "x" })).toEqual({
      allowed: true,
    });
    expect(pinned("Read", read("/work/repo/a"))).toEqual({ allowed: true });
  });

  it("denies every other tool, including write, shell, web and agents", () => {
    const tools = [
      "Bash",
      "Edit",
      "Write",
      "WebFetch",
      "WebSearch",
      "Agent",
      "mcp__x__y",
    ];
    expect(tools.map((tool) => decide(tool, read("/work/repo/a")))).toEqual(
      tools.map(() => false),
    );
  });

  it("denies paths that leave the worktree lexically or through a symlink", () => {
    const inputs = [
      read("/etc/passwd"),
      read("../other/secret"),
      read("/work/repository-sibling/a"),
      read("escape"),
      read("~/.ssh/id_ed25519"),
      {},
      read(42),
    ];
    expect(inputs.map((input) => decide("Read", input))).toEqual(
      inputs.map(() => false),
    );
    expect(decide("Grep", { path: "/Users/me/.ssh", pattern: "BEGIN" })).toBe(
      false,
    );
  });

  it("denies glob patterns that are absolute, home-relative or climb out", () => {
    expect([
      decide("Glob", { pattern: "/Users/me/.ssh/*" }),
      decide("Glob", { pattern: "~/.aws/*" }),
      decide("Glob", { pattern: "../**/*.env" }),
      decide("Glob", { pattern: "src/../../x" }),
      decide("Grep", { glob: "/etc/*", pattern: "root" }),
      decide("Grep", { glob: "../*", pattern: "root" }),
    ]).toEqual([false, false, false, false, false, false]);
  });
});

/** A coding worker: the worktree has a symlinked folder that points outside. */
const codingLinks = new Map([
  ["/work/repo", "/work/repo"],
  ["/work/repo/gitlink", "/work/repo/.git"],
  ["/work/repo/out", "/etc"],
  ["/work/repo/src", "/work/repo/src"],
]);

const decideCoding = (tool: string, toolInput: unknown) =>
  guardToolUse({
    access: "write",
    realpath: (path) => codingLinks.get(path),
    tool,
    toolInput,
    worktree,
  }).allowed;

const write = (path: unknown) =>
  Object.fromEntries([
    ["content", "x"],
    ["file_path", path],
  ]);

const skill = (name: unknown, skills?: readonly string[]) =>
  guardToolUse({
    access: "write",
    realpath: (path) => path,
    ...(skills === undefined ? {} : { skills }),
    tool: "Skill",
    toolInput: { skill: name },
    worktree: "/work",
  }).allowed;

describe("Claude coding worker tool policy", () => {
  it("allows the editors and sandboxed Bash inside the worktree", () => {
    expect([
      decideCoding("Write", write("src/new.ts")),
      decideCoding("Write", write("/work/repo/docs/new/deep.md")),
      decideCoding("Edit", write("src/index.ts")),
      decideCoding(
        "NotebookEdit",
        Object.fromEntries([["notebook_path", "notes.ipynb"]]),
      ),
      decideCoding("Bash", { command: "pnpm test" }),
      decideCoding("Read", read("src/index.ts")),
    ]).toEqual([true, true, true, true, true, true]);
  });

  it("denies writes that leave the worktree lexically, by traversal or through a link", () => {
    const inputs = [
      write("/etc/passwd"),
      write("../sibling/file.ts"),
      write("src/../../escape.ts"),
      write("/work/repository-sibling/a.ts"),
      write("out/new-file"),
      write("out/nested/new-file"),
      write("~/.zshrc"),
      write(""),
      write(42),
      {},
    ];
    expect(inputs.map((input) => decideCoding("Write", input))).toEqual(
      inputs.map(() => false),
    );
    expect(decideCoding("Edit", write("out/hosts"))).toBe(false);
  });

  it("keeps Git metadata Maia's: no edit to .git by any case or link", () => {
    expect([
      decideCoding("Write", write(".git")),
      decideCoding("Write", write(".git/config")),
      decideCoding("Edit", write("vendor/lib/.git/HEAD")),
      decideCoding("Write", write(".GIT")),
      decideCoding("Write", write(".Git/config")),
      decideCoding("Write", write("gitlink")),
      decideCoding("Write", write(".github/workflows/ci.yml")),
    ]).toEqual([false, false, false, false, false, false, true]);
  });

  it("refuses an edit through a link to nothing", () => {
    expect(
      guardToolUse({
        access: "write",
        realpath: (path) => codingLinks.get(path),
        tool: "Write",
        toolInput: write("src/new.ts"),
        unsafeLink: true,
        worktree,
      }).allowed,
    ).toBe(false);
    expect(editPathChain(worktree, "Write", write("src/a/b.ts"))).toEqual([
      "/work/repo/src",
      "/work/repo/src/a",
      "/work/repo/src/a/b.ts",
    ]);
    expect([
      editPathChain(worktree, "Write", write("../x")),
      editPathChain(worktree, "Read", read("src/a.ts")),
    ]).toEqual([[], []]);
  });

  it("refuses Bash outside the sandbox and every tool a coding worker lacks", () => {
    expect([
      decideCoding("Bash", {
        command: "cat ~/.ssh/id_ed25519",
        dangerouslyDisableSandbox: true,
      }),
      decideCoding("WebFetch", { url: "https://example.com" }),
      decideCoding("Agent", { prompt: "x" }),
      decideCoding("mcp__x__y", {}),
    ]).toEqual([false, false, false, false]);
  });

  it("loads only the Skills Maia injected through the Skill tool", () => {
    expect(skill("maia:maia-worker", ["maia:maia-worker"])).toBe(true);
    expect(skill("deep-research", ["maia:maia-worker"])).toBe(false);
    expect(skill(["maia:maia-worker"], ["maia:maia-worker"])).toBe(false);
    expect(skill("maia:maia-worker")).toBe(false);
  });

  it("keeps a reading worker away from the editors and Bash", () => {
    expect([
      decide("Write", write("src/new.ts")),
      decide("Bash", { command: "ls" }),
    ]).toEqual([false, false]);
  });
});

it("admits only explicitly configured worker MCP tool names, never other servers or approvals", () => {
  const base = {
    access: "write" as const,
    mcpTools: ["mcp__maia_worker__context_show"],
    realpath: (path: string) => path,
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
