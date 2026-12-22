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

import { editTarget, guardToolUse, placeCall } from "./guard.js";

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

const decide = (tool: string, toolInput: unknown) =>
  guardToolUse({
    tool,
    toolInput,
    worktree,
  }).allowed;

describe("Claude read-only worker tool policy", () => {
  it("allows the read tools on paths inside the worktree", () => {
    expect([
      decide("Read", read(`${worktree}/README.md`)),
      decide("Read", read("src/index.ts")),
      decide("Grep", { pattern: "TODO" }),
      decide("Grep", { glob: "*.ts", path: "docs", pattern: "x" }),
      decide("Glob", { pattern: "**/*.md" }),
      decide("Glob", { path: `${worktree}/docs`, pattern: "*.md" }),
    ]).toEqual([true, true, true, true, true, true]);
  });

  it("pins Grep and Glob without a path to the worktree", () => {
    const pinned = (tool: string, toolInput: Record<string, unknown>) =>
      guardToolUse({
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
    expect(pinned("Read", read(`${worktree}/a`))).toEqual({ allowed: true });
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
    expect(tools.map((tool) => decide(tool, read(`${worktree}/a`)))).toEqual(
      tools.map(() => false),
    );
  });

  it("denies paths that leave the worktree lexically or through a symlink", () => {
    const inputs = [
      read("/etc/passwd"),
      read("../other/secret"),
      read(`${worktree}-sibling/a`),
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

const decideCoding = (tool: string, toolInput: unknown) =>
  guardToolUse({
    access: "write",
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
    ...(skills === undefined ? {} : { skills }),
    tool: "Skill",
    toolInput: { skill: name },
    worktree: "/work",
  }).allowed;

describe("Claude coding worker tool policy", () => {
  it("allows the editors and sandboxed Bash inside the worktree", () => {
    expect([
      decideCoding("Write", write("src/new.ts")),
      decideCoding("Write", write(`${worktree}/docs/new/deep.md`)),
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
      write(`${worktree}-sibling/a.ts`),
      write("escape/new-file"),
      write("escape/nested/new-file"),
      write("~/.zshrc"),
      write(""),
      write(42),
      {},
    ];
    expect(inputs.map((input) => decideCoding("Write", input))).toEqual(
      inputs.map(() => false),
    );
    expect(decideCoding("Edit", write("escape/hosts"))).toBe(false);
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

  it("follows each link before a `..`, so every check sees where the path lies", () => {
    expect(
      guardToolUse({
        access: "write",
        tool: "Read",
        toolInput: read(`${worktree}/escape/../secret.txt`),
        worktree,
      }),
    ).toEqual({
      allowed: false,
      outsideAt: join(root, "secret.txt"),
      reason: "The path is outside the Session worktree.",
    });
    expect([
      decideCoding("Edit", write(`${worktree}/refs/../config`)),
      decideCoding("Write", write("refs/../hooks/pre-commit")),
    ]).toEqual([false, false]);
    expect(
      editTarget(
        "Write",
        placeCall({ worktree }, "Write", write("src/../refs/x")),
      ),
    ).toBe(join(worktree, ".git", "refs", "x"));
  });

  it("refuses an edit through a link to nothing before it asks a person, wherever the link leads", () => {
    symlinkSync("src/missing/new.ts", join(worktree, "ghost-inside"));
    symlinkSync(join(root, "nowhere", "x"), join(worktree, "ghost-outside"));
    const OUTSIDE = {
      allowed: false,
      reason: "The path is outside the Session worktree.",
    };
    expect([
      guardToolUse({
        access: "write",
        tool: "Write",
        toolInput: write("ghost-inside"),
        worktree,
      }),
      guardToolUse({
        access: "write",
        tool: "Write",
        toolInput: write("ghost-outside"),
        worktree,
      }),
    ]).toEqual([OUTSIDE, OUTSIDE]);
    /* Through a link to a folder that exists, a new file stays an edit in the worktree. */
    symlinkSync("src", join(worktree, "source"));
    expect(decideCoding("Write", write("source/new.ts"))).toBe(true);
    expect(
      guardToolUse({
        access: "write",
        hardLinked: true,
        tool: "Write",
        toolInput: write("src/new.ts"),
        worktree,
      }).allowed,
    ).toBe(false);
    expect([
      editTarget("Write", placeCall({ worktree }, "Write", write("src/a.ts"))),
      editTarget("Write", placeCall({ worktree }, "Write", write("../x"))),
      editTarget("Read", placeCall({ worktree }, "Read", read("src/a.ts"))),
    ]).toEqual([join(worktree, "src", "a.ts"), undefined, undefined]);
  });

  it("keeps Git metadata Maia's by the name a call gives it, wherever the name leads", () => {
    const aliased = join(root, "aliased");
    mkdirSync(join(aliased, "store"), { recursive: true });
    symlinkSync("store", join(aliased, ".git"));
    expect(
      guardToolUse({
        access: "write",
        tool: "Edit",
        toolInput: write(".git/config"),
        worktree: aliased,
      }),
    ).toEqual({
      allowed: false,
      reason: "Git metadata belongs to Maia; edit the files, not .git.",
    });
  });

  it("asks a person for a path named outside the worktree, even one that leads into it", () => {
    expect(decideCoding("Read", read(join(root, "alias", "README.md")))).toBe(
      false,
    );
    expect(
      guardToolUse({
        access: "write",
        tool: "Write",
        toolInput: write(join(root, "alias", "notes.md")),
        worktree,
      }),
    ).toEqual({
      allowed: false,
      outsideAt: join(worktree, "notes.md"),
      reason: "The path is outside the Session worktree.",
    });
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

const decideMcp = (tool: string) =>
  guardToolUse({
    mcpServerTools: ["mcp__maia_mcp_echo__"],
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
