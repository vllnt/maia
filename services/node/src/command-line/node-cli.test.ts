import { LOCAL_NODE_MAX_PROFILE_LENGTH } from "@maiaos/protocol/node-profile";
import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import type { RunDesktopNodeOptions } from "../application/index.js";

import { type NodeCliIo, runNodeCli } from "./node-cli.js";

const VERSION = "0.0.0";

const createHarness = () => {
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

describe("maia-node desktop runtime profiles", () => {
  it("preserves the default desktop options when no profile is supplied", () => {
    const harness = createHarness();

    expect(harness.execute(["--desktop"])).toBe(0);
    expect(harness.starts).toEqual([{ io: harness.io, version: VERSION }]);
    expect(harness.starts[0]).not.toHaveProperty("profile");
    expect(harness.stderr).toEqual([]);
    expect(harness.stdout).toEqual([]);
  });

  it("forwards an explicit profile in either argument order with JSON anywhere", () => {
    const afterDesktop = createHarness();
    const beforeDesktop = createHarness();

    expect(
      afterDesktop.execute(["--desktop", "--json", "--profile", "work"]),
    ).toBe(0);
    expect(afterDesktop.starts).toEqual([
      { io: afterDesktop.io, profile: "work", version: VERSION },
    ]);

    expect(
      beforeDesktop.execute(["--profile", "--json", "work", "--desktop"]),
    ).toBe(0);
    expect(beforeDesktop.starts).toEqual([
      { io: beforeDesktop.io, profile: "work", version: VERSION },
    ]);
  });

  it("accepts the public maximum profile length", () => {
    const harness = createHarness();
    const profile = `a${"b".repeat(LOCAL_NODE_MAX_PROFILE_LENGTH - 1)}`;

    expect(harness.execute(["--desktop", "--profile", profile])).toBe(0);
    expect(harness.starts).toEqual([
      { io: harness.io, profile, version: VERSION },
    ]);
  });

  it("rejects duplicate, missing, and out-of-context profile options before startup", () => {
    const invalidArguments = [
      ["--desktop", "--profile", "one", "--profile", "two"],
      ["--desktop", "--profile"],
      ["--profile", "work"],
      ["help", "--profile", "work"],
      ["--version", "--profile", "work"],
    ] as const;

    invalidArguments.forEach((arguments_) => {
      expectInvalidWithoutStartup(["--json", ...arguments_]);
    });
  });

  it("rejects malformed profiles before startup", () => {
    const malformedProfiles = [
      "",
      `a${"b".repeat(LOCAL_NODE_MAX_PROFILE_LENGTH)}`,
      "../other",
      "nested/profile",
      ".hidden",
      "a\nb",
      "a\u001Bb",
    ];

    malformedProfiles.forEach((profile) => {
      expectInvalidWithoutStartup([
        "--desktop",
        "--profile",
        profile,
        "--json",
      ]);
    });
  });
});

describe("maia-node bootstrap channel option", () => {
  it("forwards the bootstrap channel only with the desktop command", () => {
    const harness = createHarness();

    expect(
      harness.execute([
        "--desktop",
        "--bootstrap-channel",
        "--profile",
        "work",
      ]),
    ).toBe(0);
    expect(harness.starts).toEqual([
      {
        bootstrapChannel: true,
        io: harness.io,
        profile: "work",
        version: VERSION,
      },
    ]);
  });

  it("leaves the channel off by default", () => {
    const harness = createHarness();

    expect(harness.execute(["--desktop"])).toBe(0);
    expect(harness.starts[0]).not.toHaveProperty("bootstrapChannel");
  });

  it("rejects a duplicate or out-of-context channel option before startup", () => {
    const invalidArguments = [
      ["--desktop", "--bootstrap-channel", "--bootstrap-channel"],
      ["--bootstrap-channel"],
      ["help", "--bootstrap-channel"],
      ["--version", "--bootstrap-channel"],
      ["--bootstrap-channel", "--profile", "work"],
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
