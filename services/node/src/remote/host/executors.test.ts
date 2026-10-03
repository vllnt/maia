import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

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
        ["exe_claude"]: "discovered;bad;;;;;;not found",
        ["exe_codex"]:
          "override;bad;/home/u/shared/codex;;;;;/home/u/shared is writable by its group or others, or not canonical",
      }),
      runtime,
    );
    expect(unsafe.executors.map((executor) => executor.state)).toEqual([
      "unavailable",
      "unavailable",
    ]);
    expect(unsafe.executors[0]?.reason).toBe(
      "/home/u/shared is writable by its group or others, or not canonical",
    );
    expect(unsafe.pathDirectories).toEqual([]);
  });

  it("refuses a node interpreter that failed its checks and keeps system directories out of the pins", () => {
    const plan = planExecutors(
      factsFrom({
        ["exe_claude"]: `discovered;ok;/usr/bin/claude;/usr/bin/claude;${sha("c")};none;claude;`,
        ["exe_codex"]: `discovered;ok;${NVM}/bin/codex;${NVM}/bin/codex.js;${sha("a")};env:node;codex,node;`,
        ["exenode_codex"]: `bad;${NVM}/bin/node;;;${NVM}/bin/node is writable by others or owned by another user`,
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
      reason: "/home/u/my bin/codex has characters a unit cannot hold",
      state: "unavailable",
    });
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
          "discovered;bad;/home/u/.local/bin/claude;;;;;/home/u/.local/bin is writable by a shared group or others, or not canonical",
      }),
      runtime,
    );
    expect(refused.executors[1]).toEqual({
      executor: "claude-code",
      path: "/home/u/.local/bin/claude",
      reason:
        "/home/u/.local/bin is writable by a shared group or others, or not canonical",
      source: "discovered",
      state: "unavailable",
    });
    expect(refused.pathDirectories).toEqual([]);
  });
});

const runShell = (script: string) =>
  spawnSync("/bin/sh", ["-c", script], { encoding: "utf8" });

const probeFunctions = (): string =>
  renderExecutorProbeLines({})
    .filter((line) => !/^(?:probe_exe |p system_names |upg=)/u.test(line))
    .join("\n");

const verdict = (
  etc: string,
  identity: { gid: string; group: string; user: string },
) =>
  runShell(
    [
      probeFunctions(),
      `private_gid '${etc}/passwd' '${etc}/group' '${identity.user}' '${identity.gid}' '${identity.group}'`,
    ].join("\n"),
  );

describe("the user's private group", () => {
  const root = mkdtempSync(join(tmpdir(), "maia-private-group-"));
  const files = (passwd: string, group: string) => {
    const directory = mkdtempSync(join(root, "etc-"));
    writeFileSync(join(directory, "passwd"), passwd);
    writeFileSync(join(directory, "group"), group);
    return directory;
  };
  const USER = { gid: "1000", group: "u", user: "u" };
  const PASSWD =
    "root:x:0:0::/root:/bin/sh\nu:x:1000:1000::/home/u:/bin/bash\n";
  const GROUP = "root:x:0:\nsudo:x:27:u\nu:x:1000:\n";

  it("accepts a group named after the user with no other member or primary user", () => {
    const result = verdict(files(PASSWD, GROUP), USER);
    expect(result.status).toBe(0);
    expect(result.stdout).toBe("1000");
    expect(verdict(files(PASSWD, "u:x:1000:u\n"), USER).stdout).toBe("1000");
  });

  it("refuses every other group", () => {
    const refused = [
      verdict(files(PASSWD, GROUP), { ...USER, group: "staff" }),
      verdict(files(PASSWD, "u:x:1000:v\n"), USER),
      verdict(files(PASSWD, "u:x:1000:u,v\n"), USER),
      verdict(files(PASSWD, "u:x:1000:\nshared:x:1000:\n"), USER),
      verdict(files(PASSWD, "root:x:0:\n"), USER),
      verdict(files(`${PASSWD}v:x:1001:1000::/home/v:/bin/sh\n`, GROUP), USER),
      verdict(files(PASSWD, GROUP), { ...USER, gid: "" }),
    ];
    refused.forEach((result) => {
      expect(result.status).not.toBe(0);
      expect(result.stdout).toBe("");
    });
  });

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
