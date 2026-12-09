import { describe, expect, it } from "vitest";

import {
  sessionCredentialFile,
  sessionCredentialRoot,
} from "../../session-credential/index.js";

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

  it("denies brace patterns when any alternative climbs out or turns absolute", () => {
    const climbing = [
      decide("Glob", { pattern: "{..,src}/**" }),
      decide("Glob", { pattern: "{../*,src/**}" }),
      decide("Glob", { pattern: "{/,src/}**" }),
      decide("Glob", { pattern: ".{.,x}/**" }),
      decide("Glob", { pattern: "{x,}/etc/*" }),
      decide("Grep", { glob: "{..,src}/*", pattern: "root" }),
      // Past 64 alternatives the guard stops reading and refuses.
      decide("Glob", { pattern: "{a,b}".repeat(7) }),
    ];
    expect(climbing).toEqual(climbing.map(() => false));
    expect([
      decide("Glob", { pattern: "**/*.{ts,tsx}" }),
      decide("Glob", { pattern: "{src,test}/**/*.md" }),
      decide("Grep", { glob: "*.{js,mjs}", pattern: "x" }),
    ]).toEqual([true, true, true]);
  });

  it("takes only a whole `..` as a step up in a pattern, and an escaped character as itself", () => {
    const allowed = [
      decide("Glob", { pattern: "src/..canary/**" }),
      decide("Glob", { pattern: "src/.../**" }),
      // Escaped braces name a folder called `{..,src}`.
      decide("Glob", { pattern: String.raw`\{..,src\}/**` }),
      decide("Grep", { glob: String.raw`docs/\{a,b\}.md`, pattern: "x" }),
    ];
    expect(allowed).toEqual(allowed.map(() => true));
    const climbing = [
      // Escaped dots are still dots: `src/../x`.
      decide("Glob", { pattern: String.raw`src/\.\./x` }),
      // An escaped comma joins; an escaped backslash before one does not.
      decide("Glob", { pattern: String.raw`{x\\,..}/*` }),
      decide("Glob", { pattern: String.raw`\/etc/*` }),
      // A closing brace with no opening one before it hides no group.
      decide("Glob", { pattern: "}/{..,x}/*" }),
    ];
    expect(climbing).toEqual(climbing.map(() => false));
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

it("admits ToolSearch only beside Maia's worker MCP tools, so Claude fetches a group it loaded in the same turn", () => {
  const base = {
    mcpTools: ["mcp__maia_worker__session_tools_show"],
    realpath: (path: string) => path,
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
  const runtime = "/run/user/1000/maia/abc";
  const auth = "/home/u/.maia/auth.json";
  const denialLinks = new Map([
    ["/work/repo/link-auth", auth],
    ["/work/repo/link-runtime", runtime],
    ["/work/repo/link-sys", "/sys/fs/cgroup/tree/pids.max"],
  ]);
  const guarded = (tool: string, toolInput: unknown) =>
    guardToolUse({
      access: "write",
      readDenials: [runtime, auth],
      realpath: (path) => denialLinks.get(path),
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
      guarded("Grep", { path: "/run/user/1000", pattern: "x" }),
      guarded("Glob", { path: "/", pattern: "**/auth.json" }),
    ].forEach((decision) => {
      expect(decision).toEqual(NODE_PRIVATE);
    });
  });

  it("asks the identity check with the path unnormalized, and refuses what it finds denied or cannot locate", () => {
    const asked: string[] = [];
    const decide = (reach: "clear" | "denied" | "unresolved") =>
      guardToolUse({
        access: "write",
        denialReach: (path, denials) => {
          asked.push(`${path} ${denials.join(",")}`);
          return reach;
        },
        readDenials: [runtime],
        realpath: () => void 0,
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
    expect(asked[0]).toBe(`${worktree}/link/../notes.md ${runtime}`);
  });

  it("refuses another Session's credential file under the denied root and asks no person", () => {
    const state = "/home/u/.local/state/maia/state/abc";
    expect(
      guardToolUse({
        access: "read",
        readDenials: [sessionCredentialRoot(state)],
        realpath: (path) => path,
        tool: "Read",
        toolInput: read(sessionCredentialFile(state, "session-other")),
        worktree,
      }),
    ).toEqual(NODE_PRIVATE);
  });

  it("still lets a person decide other paths outside the worktree", () => {
    expect(guarded("Read", read("/etc/hosts"))).toEqual({
      allowed: false,
      outsideAt: "/etc/hosts",
      reason: "The path is outside the Session worktree.",
    });
  });

  it("refuses an edit under /sys, named or through a link, and asks no person", () => {
    const KERNEL = {
      allowed: false,
      reason: "Files under /sys belong to the kernel; no Session edits them.",
    };
    expect([
      guarded("Write", write("/sys/fs/cgroup/tree/pids.max")),
      guarded("Edit", write("link-sys")),
    ]).toEqual([KERNEL, KERNEL]);
    // Reading /sys stays a person's call, as under Landlock.
    expect(guarded("Read", read("/sys/fs/cgroup/tree/pids.max"))).toMatchObject(
      { outsideAt: "/sys/fs/cgroup/tree/pids.max" },
    );
  });

  it("takes only a whole `..` as a step up, so `..canary` lies where it is named", () => {
    expect(guarded("Read", read(`${runtime}/..canary`))).toEqual(NODE_PRIVATE);
    expect(guarded("Write", write("/sys/..canary"))).toEqual({
      allowed: false,
      reason: "Files under /sys belong to the kernel; no Session edits them.",
    });
    expect(guarded("Read", read("..canary"))).toEqual({ allowed: true });
  });
});

const decideMcp = (tool: string) =>
  guardToolUse({
    mcpServerTools: ["mcp__maia_mcp_echo__"],
    realpath: (path) => links.get(path),
    tool,
    toolInput: {},
    worktree,
  }).allowed;

describe("Claude selected MCP server tools", () => {
  it("allows the tools of a selected server by its prefix, and no other server's", () => {
    expect([
      decideMcp("mcp__maia_mcp_echo__say"),
      decideMcp("mcp__maia_mcp_echoes__say"),
      decideMcp("mcp__personal__say"),
    ]).toEqual([true, false, false]);
  });
});
