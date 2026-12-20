import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import { createHarness, VERSION } from "../../testing/command-line-harness.js";
import { runNodeCli } from "../index.js";

describe("maia-node version", () => {
  const commit = "0123456789abcdef0123456789abcdef01234567";

  it("names the build's source commit in JSON, keeps the text the version alone, and hands the commit to the Node", () => {
    const harness = createHarness(commit);

    expect(harness.execute(["--json", "version"])).toBe(0);
    expect(harness.execute(["version"])).toBe(0);
    expect(harness.execute(["--version"])).toBe(0);
    expect(harness.execute([])).toBe(0);
    const [json, ...text] = harness.stdout;
    expect(JSON.parse(json ?? "")).toEqual({
      ok: true,
      result: {
        command: "version",
        commit,
        name: "maia-node",
        version: VERSION,
      },
    });
    expect(text).toEqual([`${VERSION}\n`, `${VERSION}\n`]);
    expect(harness.starts).toEqual([
      { commit, io: harness.io, version: VERSION },
    ]);
  });

  it("names no commit when the build embeds none", () => {
    const harness = createHarness();

    expect(harness.execute(["--json", "--version"])).toBe(0);
    expect(JSON.parse(harness.stdout.join(""))).toEqual({
      ok: true,
      result: { command: "version", name: "maia-node", version: VERSION },
    });
  });
});

describe("maia-node remote and bridge commands", () => {
  it("lists the bridge, release and remote commands in help", () => {
    const harness = createHarness();

    expect(harness.execute(["--json", "--help"])).toBe(0);
    const help = JSON.parse(harness.stdout.join("")) as {
      readonly result: {
        readonly commands: readonly { readonly name: string }[];
      };
    };
    expect(help.result.commands.map((command) => command.name)).toEqual([
      "bridge",
      "desktop",
      "help",
      "release",
      "remote",
      "service",
      "state",
      "version",
    ]);
  });

  it("says in help that a manual rollback never restores the database", () => {
    const harness = createHarness();

    harness.execute(["--json", "--help"]);
    const help = JSON.parse(harness.stdout.join("")) as {
      readonly result: {
        readonly commands: readonly {
          readonly name: string;
          readonly summary: string;
        }[];
      };
    };
    const remote = help.result.commands.find(
      (command) => command.name === "remote",
    );
    expect(remote?.summary).toContain("never restores the database");
  });
});

type HelpOutput = {
  readonly result: {
    readonly commands: readonly { readonly name: string }[];
    readonly usage: readonly string[];
  };
};

const topLevelUsage = (): readonly string[] => {
  const harness = createHarness();
  harness.execute(["--json", "--help"]);
  return (JSON.parse(harness.stdout.join("")) as HelpOutput).result.usage;
};

describe("maia-node command group help and a leading --json", () => {
  const groups = ["bridge", "release", "remote", "service", "state"] as const;

  it.each(groups)(
    "prints %s's own lines of the help with --help, in text and JSON, and starts nothing",
    (group) => {
      const lines = topLevelUsage().filter((line) =>
        line.startsWith(`maia-node ${group} `),
      );
      const text = createHarness();
      const json = createHarness();

      expect(text.execute([group, "--help"])).toBe(0);
      expect(json.execute(["--json", group, "--help"])).toBe(0);

      expect(lines.length).toBeGreaterThan(0);
      expect(
        lines.filter((line) => !text.stdout.join("").includes(line)),
      ).toEqual([]);
      expect(text.stderr).toEqual([]);
      const help = JSON.parse(json.stdout.join("")) as HelpOutput;
      expect(help.result.usage).toEqual(lines);
      expect(help.result.commands.map(({ name }) => name)).toEqual([group]);
      expect([...text.starts, ...json.starts]).toEqual([]);
    },
  );

  it.each([
    [["release", "bogus"]],
    [["service", "bogus"]],
    [["remote", "probe"]],
    [["bridge", "--profile", "../x"]],
  ])(
    "answers %j with a leading --json as with a trailing one",
    (arguments_) => {
      const leading = createHarness();
      const trailing = createHarness();

      const leadingExit = leading.execute(["--json", ...arguments_]);
      const trailingExit = trailing.execute([...arguments_, "--json"]);

      expect(leadingExit).toBe(trailingExit);
      expect(leading.stdout).toEqual(trailing.stdout);
      expect(leading.stderr).toEqual(trailing.stderr);
      expect(leading.stderr.join("")).not.toContain(
        "The start, help and version forms accept no additional arguments.",
      );
    },
  );
});

describe("maia-node group help only in its exact shapes", () => {
  it.each([
    [["--json", "release", "--help", "--json"]],
    [["release", "--help", "--bogus", "--json"]],
    [["release", "--help", "--profile", "work", "--json"]],
    [["state", "--help", "--bootstrap-channel", "--json"]],
    [["state", "--help", "--error-file", "/tmp/a", "--json"]],
    [["bridge", "--profile", "-h", "--json"]],
    [["release", "--profile", "--help", "--json"]],
    [["bridge", "bogus", "--help", "--json"]],
    [["state", "bogus", "--help", "--json"]],
    [["release", "bogus", "--help", "--json"]],
    [["service", "bogus", "--help", "--json"]],
    [["remote", "bogus", "--help", "--json"]],
    [["release", "--help", ...Array.from({ length: 10 }, () => "x"), "--json"]],
    [["release", "--help", "a".repeat(5000), "--json"]],
  ])("refuses %j as usage, not help", (arguments_) => {
    const harness = createHarness();

    expect(harness.execute(arguments_)).toBe(64);
    expect(harness.stdout).toEqual([]);
    expect(harness.starts).toEqual([]);
    expect(JSON.parse(harness.stderr.join(""))).toMatchObject({ ok: false });
  });

  it.each([
    [["release", "status", "--help"]],
    [["release", "-h"]],
    [["remote", "probe", "-h"]],
    [["service", "show", "--help"]],
    [["state", "check", "--help", "--json"]],
    [["release", "--help", "--json"]],
    [["--json", "remote", "install", "--help"]],
  ])("prints the group's help for %j", (arguments_) => {
    const harness = createHarness();

    expect(harness.execute(arguments_)).toBe(0);
    expect(harness.stderr).toEqual([]);
    expect(harness.starts).toEqual([]);
    expect(harness.stdout.join("")).toContain(
      `maia-node ${String(arguments_.find((word) => word !== "--json"))} `,
    );
  });

  it("answers a command that succeeds with a leading --json as with a trailing one", async () => {
    const home = await mkdtemp(join(tmpdir(), "maia-node-cli-json-"));
    try {
      const run = async (arguments_: readonly string[]) => {
        const stdout: string[] = [];
        const stderr: string[] = [];
        const code = await Effect.runPromise(
          runNodeCli(arguments_, {
            io: {
              stderr: (text) => {
                stderr.push(text);
              },
              stdout: (text) => {
                stdout.push(text);
              },
            },
            releaseHome: home,
            runtimeRootOverride: home,
            version: VERSION,
          }),
        );
        return { code, stderr, stdout };
      };
      const leading = await run(["--json", "release", "status"]);
      const trailing = await run(["release", "status", "--json"]);

      expect(leading.code).toBe(0);
      expect(leading).toEqual(trailing);
    } finally {
      await rm(home, { force: true, recursive: true });
    }
  });
});
