import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, describe, expect, it } from "vitest";

import {
  parseExecutorFacts,
  pinnedDirectoriesFromPath,
  planExecutors,
  renderExecutorProbeLines,
} from "./executors.js";

const sha = (digit: string) => digit.repeat(64);
const runtime = {
  bin: "/home/u/.maia/runtime/node-aaaaaaaaaaaa/bin",
  sha256: sha("f"),
};
const NVM = "/home/u/.nvm/versions/node/v22.1.0";

const factsFrom = (lines: Readonly<Record<string, string>>) =>
  parseExecutorFacts(new Map(Object.entries(lines)));

const NPM_CODEX = {
  ["exe_codex"]: `discovered;ok;${NVM}/bin/codex;${NVM}/lib/node_modules/@openai/codex/bin/codex.js;${sha("a")};env:node;codex,node;`,
  ["exenode_codex"]: `ok;${NVM}/bin/node;${NVM}/bin/node;${sha("b")};`,
};
const NATIVE_CLAUDE = {
  ["exe_claude"]: `discovered;ok;/home/u/.local/bin/claude;/home/u/.local/share/claude/versions/2.1.0;${sha("c")};none;claude;`,
};

describe("executor pins", () => {
  it("pins an npm script with the node beside it and a native binary", () => {
    const plan = planExecutors(
      factsFrom({ ...NPM_CODEX, ...NATIVE_CLAUDE }),
      runtime,
    );
    expect(plan.pathDirectories).toEqual([`${NVM}/bin`, "/home/u/.local/bin"]);
    expect(plan.executors).toEqual([
      {
        executor: "codex-cli",
        interpreter: { path: `${NVM}/bin/node`, sha256: sha("b") },
        path: `${NVM}/bin/codex`,
        realPath: `${NVM}/lib/node_modules/@openai/codex/bin/codex.js`,
        sha256: sha("a"),
        source: "discovered",
        state: "available",
      },
      {
        executor: "claude-code",
        path: "/home/u/.local/bin/claude",
        realPath: "/home/u/.local/share/claude/versions/2.1.0",
        sha256: sha("c"),
        source: "discovered",
        state: "available",
      },
    ]);
  });

  it("runs an env-node script without a node beside it on the Maia runtime", () => {
    const plan = planExecutors(
      factsFrom({
        ["exe_codex"]: `override;ok;/opt/codex/bin/codex;/opt/codex/bin/codex;${sha("a")};env:node;codex;`,
      }),
      runtime,
    );
    expect(plan.executors[0]).toMatchObject({
      interpreter: { path: `${runtime.bin}/node`, sha256: runtime.sha256 },
      source: "override",
      state: "available",
    });
    expect(plan.executors[1]).toMatchObject({
      reason: "not probed",
      state: "unavailable",
    });
    expect(plan.pathDirectories).toEqual(["/opt/codex/bin"]);
  });

  it("marks a missing, unsafe or shadowed executor unavailable and adds no directory for it", () => {
    const plan = planExecutors(
      factsFrom({
        ["exe_claude"]: `discovered;ok;/home/u/bin/claude;/home/u/bin/claude;${sha("c")};none;claude;`,
        ["exe_codex"]: `discovered;ok;/home/u/tools/codex;/home/u/tools/codex;${sha("a")};none;codex,claude;`,
      }),
      runtime,
    );
    expect(plan.executors[0]?.state).toBe("available");
    expect(plan.executors[1]).toMatchObject({
      reason: "/home/u/tools/claude shadows it on the unit's PATH",
      state: "unavailable",
    });
    expect(plan.pathDirectories).toEqual(["/home/u/tools"]);
    const unsafe = planExecutors(
      factsFrom({
        ["exe_claude"]: "discovered;bad;;;;;;notFound",
        ["exe_codex"]:
          "override;bad;/home/u/shared/codex;;;;;unsafeDirectory;/home/u/shared",
      }),
      runtime,
    );
    expect(unsafe.executors.map((executor) => executor.state)).toEqual([
      "unavailable",
      "unavailable",
    ]);
    expect(unsafe.executors[0]?.reason).toBe(
      "/home/u/shared is writable by a shared group or others, or changed during the check",
    );
    expect(unsafe.executors[1]?.reason).toBe("not found");
    expect(unsafe.pathDirectories).toEqual([]);
  });

  it("refuses a node interpreter that failed its checks and keeps system directories out of the pins", () => {
    const plan = planExecutors(
      factsFrom({
        ["exe_claude"]: `discovered;ok;/usr/bin/claude;/usr/bin/claude;${sha("c")};none;claude;`,
        ["exe_codex"]: `discovered;ok;${NVM}/bin/codex;${NVM}/bin/codex.js;${sha("a")};env:node;codex,node;`,
        ["exenode_codex"]: `bad;${NVM}/bin/node;;;unsafeFile;${NVM}/bin/node`,
        ["system_names"]: "/usr/local/bin: /usr/bin:claude /bin:",
      }),
      runtime,
    );
    expect(plan.executors[0]).toMatchObject({
      reason: `its node interpreter is unsafe: ${NVM}/bin/node is writable by others or owned by another user`,
      state: "unavailable",
    });
    expect(plan.executors[1]?.state).toBe("available");
    expect(plan.pathDirectories).toEqual([]);
  });

  it("treats a path a unit cannot hold as unavailable", () => {
    const plan = planExecutors(
      factsFrom({
        ["exe_codex"]: `discovered;ok;/home/u/my bin/codex;/home/u/my bin/codex;${sha("a")};none;codex;`,
      }),
      runtime,
    );
    expect(plan.executors[0]).toMatchObject({
      reason: "A path it needs has characters a unit cannot hold",
      state: "unavailable",
    });
    expect(plan.executors[0]).not.toHaveProperty("path");
  });

  it("recovers the pinned directories from a unit PATH", () => {
    expect(
      pinnedDirectoriesFromPath(
        `/home/u/.maia/versions/0.1.0-aaaaaaaaaaaa/bin:${NVM}/bin:/home/u/.maia/runtime/node-1/bin:/usr/local/bin:/usr/bin:/bin`,
        "/home/u/.maia",
      ),
    ).toEqual([`${NVM}/bin`]);
    expect(pinnedDirectoriesFromPath(undefined, "/home/u/.maia")).toEqual([]);
  });

  it("quotes overrides and refuses one that is not a plain path", () => {
    const lines = renderExecutorProbeLines({ codex: "/opt/codex/bin/codex" });
    expect(lines).toContain("probe_exe codex '/opt/codex/bin/codex'");
    expect(lines).toContain("probe_exe claude ''");
    expect(() => renderExecutorProbeLines({ claude: "/opt/$(id)" })).toThrow(
      TypeError,
    );
  });

  it("pins an executor the probe accepted in the user's private group directory", () => {
    const plan = planExecutors(factsFrom(NATIVE_CLAUDE), runtime);
    expect(plan.executors[1]).toMatchObject({
      path: "/home/u/.local/bin/claude",
      state: "available",
    });
    const refused = planExecutors(
      factsFrom({
        ["exe_claude"]:
          "discovered;bad;/home/u/.local/bin/claude;;;;;unsafeDirectory;/home/u/.local/bin",
      }),
      runtime,
    );
    expect(refused.executors[1]).toEqual({
      executor: "claude-code",
      path: "/home/u/.local/bin/claude",
      reason:
        "/home/u/.local/bin is writable by a shared group or others, or changed during the check",
      source: "discovered",
      state: "unavailable",
    });
    expect(refused.pathDirectories).toEqual([]);
  });
});

const SECRET = "sk-live-SECRET";
const UNRECOGNIZED = "the probe reported a failure Maia does not recognize";
const UNSAFE_NODE = `${NVM}/bin/node`;
const NODE_SCRIPT = {
  ["exe_codex"]: `discovered;ok;${NVM}/bin/codex;${NVM}/bin/codex.js;${sha("a")};env:node;codex,node;`,
};
const INTERPRETER_SCRIPT = {
  ["exe_codex"]: `discovered;ok;/opt/c/codex;/opt/c/codex.js;${sha("a")};abs:/opt/py/python;codex;`,
};

const FAILURES = [
  ["notAbsolute", "", "not an absolute path"],
  ["notFound", "", "not found"],
  ["tooManyLinks", "", "more than 8 symbolic links"],
  [
    "unsafeDirectory",
    "/home/u/shared",
    "/home/u/shared is writable by a shared group or others, or changed during the check",
  ],
  [
    "unsafeFile",
    "/home/u/bin/claude",
    "/home/u/bin/claude is writable by others or owned by another user",
  ],
  [
    "notExecutable",
    "/home/u/bin/claude",
    "/home/u/bin/claude is not an executable file",
  ],
  [
    "unreadableLink",
    "/home/u/bin/claude",
    "/home/u/bin/claude is an unreadable link",
  ],
  [
    "unresolvableLink",
    "/home/u/bin/target",
    "/home/u/bin/target is missing, not a directory or cannot be resolved",
  ],
] as const;

describe("executor failures in the probe's words", () => {
  it.each(FAILURES)("words %s locally", (id, at, reason) => {
    const plan = planExecutors(
      factsFrom({
        ["exe_claude"]: `discovered;bad;/home/u/bin/claude;;;;;${id};${at}`,
      }),
      runtime,
    );
    expect(plan.executors[1]).toEqual({
      executor: "claude-code",
      path: "/home/u/bin/claude",
      reason,
      source: "discovered",
      state: "unavailable",
    });
  });

  it.each([
    [
      "a reason the probe did not take from the table",
      { ["exe_claude"]: `discovered;bad;/home/u/bin/claude;;;;;${SECRET}` },
      UNRECOGNIZED,
    ],
    [
      "a failure ID with text after it",
      { ["exe_claude"]: `discovered;bad;;;;;;notFound;${SECRET}` },
      "not found",
    ],
    [
      "an offending path that is not a path",
      {
        ["exe_claude"]: `discovered;bad;/home/u/bin/claude;;;;;unsafeDirectory;${SECRET}`,
      },
      "A path it needs is writable by a shared group or others, or changed during the check",
    ],
    [
      "an offending path with a separator inside",
      {
        ["exe_claude"]: `discovered;bad;/home/u/bin/claude;;;;;unsafeDirectory;/home/u;${SECRET}`,
      },
      "A path it needs is writable by a shared group or others, or changed during the check",
    ],
    [
      "a binary path that is not a path",
      { ["exe_claude"]: `discovered;bad;${SECRET};;;;;notFound` },
      "not found",
    ],
    [
      "an accepted binary whose paths are not paths",
      {
        ["exe_claude"]: `discovered;ok;${SECRET};${SECRET};${sha("c")};none;claude;`,
      },
      "A path it needs has characters a unit cannot hold",
    ],
    [
      "a node interpreter that failed with free text",
      { ...NODE_SCRIPT, ["exenode_codex"]: `bad;${UNSAFE_NODE};;;${SECRET}` },
      `its node interpreter is unsafe: ${UNRECOGNIZED}`,
    ],
    [
      "a node interpreter accepted with paths that are not paths",
      {
        ...NODE_SCRIPT,
        ["exenode_codex"]: `ok;${SECRET};${SECRET};${sha("b")};`,
      },
      "its node interpreter is unsafe: A path it needs has characters a unit cannot hold",
    ],
    [
      "a shebang interpreter that failed with free text",
      {
        ...INTERPRETER_SCRIPT,
        ["exeint_codex"]: `bad;/opt/py/python;;;${SECRET}`,
      },
      `its interpreter /opt/py/python is unsafe: ${UNRECOGNIZED}`,
    ],
  ])("keeps %s out of the plan", (_label, lines, reason) => {
    const plan = planExecutors(factsFrom(lines), runtime);
    expect(JSON.stringify(plan)).not.toContain(SECRET);
    expect(plan.executors.map((executor) => executor.reason)).toContain(reason);
  });
});

const runShell = (script: string) =>
  spawnSync("/bin/sh", ["-c", script], { encoding: "utf8" });

const probeFunctions = (): string =>
  renderExecutorProbeLines({})
    .filter((line) => !/^(?:probe_exe |p system_names |upg=)/u.test(line))
    .join("\n");

describe("the probe's w_ok", () => {
  const root = mkdtempSync(join(tmpdir(), "maia-private-group-"));

  /** GNU `stat -c` on Linux; the same fields from BSD `stat -f` on macOS. */
  const STAT_SHIM =
    process.platform === "darwin"
      ? 'stat() { case $2 in %u) f=%u;; %g) f=%g;; %a) f=%Lp;; esac; shift 3; command stat -f "$f" -- "$1"; }'
      : "";

  it("accepts a 775 directory only in the private group and never a world-writable one", () => {
    const directory = join(root, "bin");
    mkdirSync(directory, { recursive: true });
    const check = (mode: number, upg: "" | "own") => {
      chmodSync(directory, mode);
      return runShell(
        [
          'uid=$(id -u); p() { printf "%s=%s\\n" "$1" "$2"; }',
          STAT_SHIM,
          probeFunctions(),
          upg === "own" ? `upg=$(stat -c %g -- '${directory}')` : 'upg=""',
          `w_ok '${directory}'`,
        ].join("\n"),
      ).status;
    };
    expect(check(0o755, "")).toBe(0);
    expect(check(0o775, "own")).toBe(0);
    expect(check(0o775, "")).not.toBe(0);
    expect(check(0o777, "own")).not.toBe(0);
    expect(check(0o757, "own")).not.toBe(0);
    rmSync(root, { force: true, recursive: true });
  });
});

/** The `key=value` lines the probe functions print for `calls`. */
const probeLines = (calls: string, stubs = ""): ReadonlyMap<string, string> => {
  const { stdout } = runShell(
    [
      "set -u",
      'p() { printf "%s=%s\\n" "$1" "$2"; }',
      probeFunctions(),
      stubs,
      calls,
    ].join("\n"),
  );
  return new Map(
    stdout
      .split("\n")
      .filter((line) => line.includes("="))
      .map((line) => [
        line.slice(0, line.indexOf("=")),
        line.slice(line.indexOf("=") + 1),
      ]),
  );
};

describe("the probe's failure lines", () => {
  const directory = mkdtempSync(join("/tmp", "maia-probe-exe-"));
  afterAll(() => {
    rmSync(directory, { force: true, recursive: true });
  });

  it("print a closed ID and the offending path, never prose", () => {
    const missing = join(directory, "missing");
    const plain = join(directory, "claude");
    writeFileSync(plain, "#!/bin/sh\n", { mode: 0o600 });
    const lines = probeLines(
      [
        `probe_exe claude '${missing}'`,
        `probe_exe codex '${plain}'`,
        "pin_line exeint_codex relative/bin",
      ].join("\n"),
    );
    expect(lines.get("exe_claude")).toBe(
      `override;bad;${missing};;;;;notFound`,
    );
    expect(lines.get("exe_codex")).toBe(
      `override;bad;${plain};;;;;notExecutable;${plain}`,
    );
    expect(lines.get("exeint_codex")).toBe("bad;relative/bin;;;notAbsolute;");
    const plan = planExecutors(parseExecutorFacts(lines), runtime);
    expect(plan.executors.map((executor) => executor.reason)).toEqual([
      `${plain} is not an executable file`,
      "not found",
    ]);
  });

  it("use only the IDs the parser words", () => {
    const script = renderExecutorProbeLines({}).join("\n");
    const printed = new Set([
      "notFound",
      ...[...script.matchAll(/why=(\w+)/gu)].map((match) => match[1]),
    ]);
    expect([...printed].sort()).toEqual(FAILURES.map(([id]) => id).sort());
    expect(script).not.toMatch(/why="[^"]/u);
  });
});

describe("the probe's symbolic-link resolution", () => {
  const root = realpathSync(mkdtempSync(join("/tmp", "maia-probe-link-")));
  const real = join(root, "node-v24.0.0", "bin");
  const shared = join(root, "shared", "bin");
  const open = join(root, "open");
  mkdirSync(real, { recursive: true });
  mkdirSync(shared, { recursive: true });
  mkdirSync(open);
  writeFileSync(join(real, "codex"), "exit 0\n", { mode: 0o755 });
  writeFileSync(join(shared, "codex"), "exit 0\n", { mode: 0o755 });
  symlinkSync("node-v24.0.0", join(root, "node"));
  symlinkSync(join(root, "shared"), join(root, "linked"));
  symlinkSync("../node-v24.0.0", join(open, "node"));
  mkdirSync(join(open, "x"));
  symlinkSync("open/x/../..", join(root, "up"));
  symlinkSync("codex", join(real, "codex-link"));
  symlinkSync("loop", join(root, "loop"));
  const withNode = join(root, "node-v25.0.0", "bin");
  mkdirSync(withNode, { recursive: true });
  writeFileSync(join(withNode, "codex"), "exit 0\n", { mode: 0o755 });
  writeFileSync(join(withNode, "node"), "exit 0\n", { mode: 0o755 });
  symlinkSync("node-v25.0.0", join(root, "node25"));
  afterAll(() => {
    rmSync(root, { force: true, recursive: true });
  });

  /**
   * The vouch rule refuses `shared` and `open` and accepts every other
   * directory, so the probe's walk decides the result whatever the host's
   * own temporary directory allows.
   */
  const unsafe = [join(root, "shared"), open].map((path) => `'${path}'`);
  const W_OK_STUB = `w_ok() { case $1 in ${unsafe.join("|")}) return 1;; esac; }`;
  const probe = (path: string) =>
    probeLines(`probe_exe codex '${path}'`, W_OK_STUB);

  it("pins the real directory behind a symbolic link whose target is safe", () => {
    const lines = probe(join(root, "node", "bin", "codex"));
    const file = join(real, "codex");
    expect(lines.get("exe_codex")).toMatch(
      new RegExp(`^override;ok;${file};${file};[a-f0-9]{64};none;codex;$`, "u"),
    );
    const plan = planExecutors(parseExecutorFacts(lines), runtime);
    expect(plan.executors[0]).toMatchObject({
      path: file,
      realPath: file,
      state: "available",
    });
    expect(plan.pathDirectories).toEqual([real]);
  });

  it("refuses a link whose real directory is writable by a shared group or others", () => {
    const lines = probe(join(root, "linked", "bin", "codex"));
    expect(lines.get("exe_codex")).toBe(
      `override;bad;${join(root, "linked", "bin", "codex")};;;;;unsafeDirectory;${shared}`,
    );
    expect(
      planExecutors(parseExecutorFacts(lines), runtime).executors[0]?.reason,
    ).toBe(
      `${shared} is writable by a shared group or others, or changed during the check`,
    );
  });

  it("refuses a link inside a directory writable by a shared group or others", () => {
    const lines = probe(join(open, "node", "bin", "codex"));
    expect(lines.get("exe_codex")).toBe(
      `override;bad;${join(open, "node", "bin", "codex")};;;;;unsafeDirectory;${open}`,
    );
  });

  it("refuses a link target whose .. leaves a directory writable by others", () => {
    const path = join(root, "up", "node-v24.0.0", "bin", "codex");
    expect(probe(path).get("exe_codex")).toBe(
      `override;bad;${path};;;;;unsafeDirectory;${join(open, "x")}`,
    );
  });

  it("follows a binary that is itself a link inside a linked directory", () => {
    const lines = probe(join(root, "node", "bin", "codex-link"));
    expect(lines.get("exe_codex")).toMatch(
      new RegExp(
        `^override;ok;${join(real, "codex-link")};${join(real, "codex")};[a-f0-9]{64};none;codex;$`,
        "u",
      ),
    );
  });

  it("pins the node beside the binary in the real directory", () => {
    const lines = probe(join(root, "node25", "bin", "codex"));
    const node = join(withNode, "node");
    expect(lines.get("exe_codex")).toMatch(/;codex,node;$/u);
    expect(lines.get("exenode_codex")).toMatch(
      new RegExp(`^ok;${node};${node};[a-f0-9]{64};$`, "u"),
    );
  });

  it("stops a link loop after 8 links", () => {
    const path = join(root, "loop", "bin", "codex");
    expect(probe(path).get("exe_codex")).toBe(
      `override;bad;${path};;;;;notFound`,
    );
    expect(probeLines(`pin_line pin '${path}'`, W_OK_STUB).get("pin")).toBe(
      `bad;${path};;;tooManyLinks;`,
    );
  });
});
