import { LOCAL_NODE_MAX_PROFILE_LENGTH } from "@maiaos/protocol/node-profile";
import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import type { RunDesktopNodeOptions } from "../application/index.js";

import { type NodeCliIo, runNodeCli } from "./node-cli.js";

const VERSION = "0.0.0";

const createHarness = (commit?: string) => {
  const stderr: string[] = [];
  const stdout: string[] = [];
  const starts: RunDesktopNodeOptions[] = [];
  const io: NodeCliIo = {
    stderr: (text) => {
      stderr.push(text);
    },
    stdout: (text) => {
      stdout.push(text);
    },
  };
  const execute = (arguments_: readonly string[]) =>
    Effect.runSync(
      runNodeCli(arguments_, {
        dependencies: {
          startDesktop: (options) =>
            Effect.sync(() => {
              starts.push(options);
            }),
        },
        ...(commit === undefined ? {} : { commit }),
        io,
        version: VERSION,
      }),
    );

  return { execute, io, starts, stderr, stdout };
};

const expectInvalidWithoutStartup = (arguments_: readonly string[]) => {
  const harness = createHarness();

  expect(harness.execute(arguments_)).toBe(64);
  expect(harness.starts).toEqual([]);
  expect(harness.stdout).toEqual([]);
  expect(JSON.parse(harness.stderr.join(""))).toMatchObject({
    error: { code: "invalid_argument" },
    ok: false,
  });
};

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

describe("maia-node start", () => {
  it.each([[[]], [["--json"]], [["--desktop"]], [["--desktop", "--json"]]])(
    "starts the Node of the default profile with %j",
    (arguments_) => {
      const harness = createHarness();

      expect(harness.execute(arguments_)).toBe(0);
      expect(harness.starts).toEqual([{ io: harness.io, version: VERSION }]);
      expect(harness.starts[0]).not.toHaveProperty("profile");
      expect(harness.starts[0]).not.toHaveProperty("bootstrapChannel");
      expect(harness.stderr).toEqual([]);
      expect(harness.stdout).toEqual([]);
    },
  );

  it.each([
    [["--profile", "work"]],
    [["--json", "--profile", "work"]],
    [["--profile", "--json", "work"]],
    [["--desktop", "--profile", "work"]],
    [["--desktop", "--json", "--profile", "work"]],
    [["--profile", "--json", "work", "--desktop"]],
  ])("starts the Node of a named profile with %j", (arguments_) => {
    const harness = createHarness();

    expect(harness.execute(arguments_)).toBe(0);
    expect(harness.starts).toEqual([
      { io: harness.io, profile: "work", version: VERSION },
    ]);
    expect(harness.stderr).toEqual([]);
  });

  it.each([[["help"]], [["--help"]], [["-h"]]])(
    "prints the help with %j and starts nothing",
    (arguments_) => {
      const harness = createHarness();

      expect(harness.execute(arguments_)).toBe(0);
      expect(harness.starts).toEqual([]);
      expect(harness.stdout.join("")).toContain(
        "maia-node [--json] [--profile <name>] [--bootstrap-channel]",
      );
      expect(harness.stderr).toEqual([]);
    },
  );

  it.each([[[]], [["--desktop"]]])(
    "accepts the public maximum profile length with %j",
    (alias) => {
      const harness = createHarness();
      const profile = `a${"b".repeat(LOCAL_NODE_MAX_PROFILE_LENGTH - 1)}`;

      expect(harness.execute([...alias, "--profile", profile])).toBe(0);
      expect(harness.starts).toEqual([
        { io: harness.io, profile, version: VERSION },
      ]);
    },
  );

  it("rejects duplicate, missing, and out-of-context profile options before startup", () => {
    const invalidArguments = [
      ["--desktop", "--profile", "one", "--profile", "two"],
      ["--profile", "one", "--profile", "two"],
      ["--desktop", "--profile"],
      ["--profile"],
      ["--desktop", "--desktop", "--profile", "work"],
      ["help", "--profile", "work"],
      ["--version", "--profile", "work"],
    ] as const;

    invalidArguments.forEach((arguments_) => {
      expectInvalidWithoutStartup(["--json", ...arguments_]);
    });
  });

  it.each([
    ["help", "'help'"],
    ["--version", "'--version'"],
    ["--background", "'--background'"],
  ])("names %s when it refuses a profile for it", (command, quoted) => {
    const harness = createHarness();

    expect(harness.execute([command, "--profile", "work"])).toBe(64);
    expect(harness.starts).toEqual([]);
    expect(harness.stderr.join("")).toContain(
      `Option '--profile' starts the Node and cannot be used with ${quoted}.`,
    );
  });

  it.each([
    [["--profile", "work", "state", "check"], "'state'"],
    [["--desktop", "--profile", "work", "help"], "'help'"],
  ])(
    "says where the option goes when a profile comes before a command (%j)",
    (arguments_, quoted) => {
      const harness = createHarness();

      expect(harness.execute(arguments_)).toBe(64);
      expect(harness.starts).toEqual([]);
      expect(harness.stderr.join("")).toContain(
        `Option '--profile' cannot come before ${quoted}; put it after the command.`,
      );
    },
  );

  it("rejects an unknown option, an unknown command and a repeated alias before startup", () => {
    const unknownCommand = createHarness();

    expectInvalidWithoutStartup(["--background", "--json"]);
    expectInvalidWithoutStartup(["--desktop", "--desktop", "--json"]);
    expectInvalidWithoutStartup(["--desktop", "help", "--json"]);
    expect(unknownCommand.execute(["serve", "--json"])).toBe(64);
    expect(unknownCommand.starts).toEqual([]);
    expect(JSON.parse(unknownCommand.stderr.join(""))).toMatchObject({
      error: { code: "command_not_implemented" },
      ok: false,
    });
  });

  it.each([[[]], [["--desktop"]]])(
    "rejects malformed profiles before startup with %j",
    (alias) => {
      const malformedProfiles = [
        "",
        `a${"b".repeat(LOCAL_NODE_MAX_PROFILE_LENGTH)}`,
        "../other",
        "nested/profile",
        ".hidden",
        "--desktop",
        "a\nb",
        "a\u001Bb",
      ];

      malformedProfiles.forEach((profile) => {
        expectInvalidWithoutStartup([...alias, "--profile", profile, "--json"]);
      });
    },
  );
});

describe("maia-node bootstrap channel option", () => {
  it.each([
    [["--bootstrap-channel", "--profile", "work"]],
    [["--desktop", "--bootstrap-channel", "--profile", "work"]],
  ])("forwards the bootstrap channel with the start %j", (arguments_) => {
    const harness = createHarness();

    expect(harness.execute(arguments_)).toBe(0);
    expect(harness.starts).toEqual([
      {
        bootstrapChannel: true,
        io: harness.io,
        profile: "work",
        version: VERSION,
      },
    ]);
  });

  it("forwards the bootstrap channel to the default profile's start", () => {
    const harness = createHarness();

    expect(harness.execute(["--bootstrap-channel"])).toBe(0);
    expect(harness.starts).toEqual([
      { bootstrapChannel: true, io: harness.io, version: VERSION },
    ]);
  });

  it("rejects a duplicate or out-of-context channel option before startup", () => {
    const invalidArguments = [
      ["--desktop", "--bootstrap-channel", "--bootstrap-channel"],
      ["--bootstrap-channel", "--bootstrap-channel"],
      ["help", "--bootstrap-channel"],
      ["--version", "--bootstrap-channel"],
      ["state", "check", "--bootstrap-channel"],
    ] as const;

    invalidArguments.forEach((arguments_) => {
      expectInvalidWithoutStartup(["--json", ...arguments_]);
    });
  });
});

describe("maia-node remote and bridge commands", () => {
  it.each([
    [["remote", "probe"]],
    [["remote", "install", "vps", "--release", "r"]],
    [["bridge", "--profile", "../x"]],
  ])("rejects %j as usage before touching a host", (arguments_) => {
    expectInvalidWithoutStartup([...arguments_, "--json"]);
  });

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
