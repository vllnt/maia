import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { protocolErrorSchema } from "@maiaos/protocol";
import { LOCAL_NODE_MAX_PROFILE_LENGTH } from "@maiaos/protocol/node-profile";
import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import type { RunDesktopNodeOptions } from "../application/index.js";
import { makeNodeRuntimeError } from "../runtime/errors/index.js";

import {
  isInformationalCommand,
  type NodeCliIo,
  ownProfileOption,
  refusesOwnCommandLine,
  runNodeCli,
  writeInvalidProfile,
} from "./node-cli.js";
import { selectProfile } from "./profile-name.js";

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
        "maia-node [--json] [--profile <name>] [--bootstrap-channel] [--error-file <path>]",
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

  it("takes this process's profile from the start's or state check's --profile, never a command group's target", () => {
    expect(ownProfileOption(["--profile", "a"])).toBe("a");
    expect(ownProfileOption(["--desktop", "--profile", "a", "--json"])).toBe(
      "a",
    );
    expect(ownProfileOption(["state", "check", "--profile", "a"])).toBe("a");
    expect(ownProfileOption([])).toBeUndefined();
    expect(
      ownProfileOption(["remote", "install", "--local", "--profile", "a"]),
    ).toBeUndefined();
    expect(
      ownProfileOption(["--json", "release", "status", "--profile", "a"]),
    ).toBeUndefined();
    expect(
      ownProfileOption(["service", "install", "--profile", "a"]),
    ).toBeUndefined();
  });

  it("gives an invalid own --profile as typed, so the start refuses it before reading any config", () => {
    expect(ownProfileOption(["--profile", "../bad"])).toBe("../bad");
    expect(ownProfileOption(["state", "check", "--profile", "../bad"])).toBe(
      "../bad",
    );
    expect(ownProfileOption(["--profile"])).toBe("");
    expect(selectProfile(ownProfileOption(["--profile", "../bad"]), "b")).toBe(
      undefined,
    );
    const json = createHarness();
    writeInvalidProfile(["--json"], json.io);
    expect(JSON.parse(json.stderr.join(""))).toMatchObject({
      error: { code: "invalid_argument" },
      ok: false,
    });
    const human = createHarness();
    writeInvalidProfile([], human.io);
    expect(human.stderr.join("")).toMatch(/^maia-node: Profile names must/u);
  });

  it("refuses the start's and state check's malformed command lines before any config read, and leaves groups to parse their own", () => {
    [
      ["--profile"],
      ["--profile", "../bad"],
      ["--profile", "a", "--profile", "b"],
      ["--desktop", "--profile", "a", "--profile", "b", "--json"],
      ["--version", "--profile", "a"],
      ["state", "check", "--profile", "../bad"],
      ["--json", "state", "check", "--profile", "a", "--profile", "b"],
    ].forEach((line) => {
      expect(refusesOwnCommandLine(line), JSON.stringify(line)).toBe(true);
    });
    [
      [],
      ["--profile", "a"],
      ["--desktop", "--profile", "a", "--json"],
      ["state", "check", "--profile", "a"],
      ["--json", "--help"],
      ["remote", "install", "--local", "--profile", "../bad"],
      ["--json", "release", "status", "--profile", "a"],
    ].forEach((line) => {
      expect(refusesOwnCommandLine(line), JSON.stringify(line)).toBe(false);
    });
  });

  it("takes the profile from MAIA_PROFILE when --profile is absent, as the CLI does", () => {
    expect(selectProfile(undefined, "b")).toBe("b");
    expect(selectProfile("a", "b")).toBe("a");
    expect(selectProfile()).toBe("default");
    expect(selectProfile(undefined, "")).toBe("default");
    expect(selectProfile(undefined, "../b")).toBeUndefined();
    const starts: RunDesktopNodeOptions[] = [];
    const exit = Effect.runSync(
      runNodeCli(["--desktop"], {
        dependencies: {
          startDesktop: (options) =>
            Effect.sync(() => {
              starts.push(options);
            }),
        },
        io: createHarness().io,
        profile:
          selectProfile(ownProfileOption(["--desktop"]), "b") ?? "default",
        version: VERSION,
      }),
    );
    expect(exit).toBe(0);
    expect(starts.map(({ profile }) => profile)).toEqual(["b"]);
  });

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

describe("maia-node error file option", () => {
  const WRITABLE_PACKAGE =
    "The managed Pi worker package is writable by group or others.";

  /** Runs a start whose Node fails with `message`, or succeeds when `fails` is false. */
  const start = (
    arguments_: readonly string[],
    fails = true,
    message = WRITABLE_PACKAGE,
  ) => {
    const stderr: string[] = [];
    const starts: RunDesktopNodeOptions[] = [];
    return Effect.runPromise(
      runNodeCli(arguments_, {
        dependencies: {
          startDesktop: (options) => {
            starts.push(options);
            return fails
              ? Effect.fail(makeNodeRuntimeError("path_invalid", message))
              : Effect.void;
          },
        },
        io: {
          stderr: (text) => {
            stderr.push(text);
          },
          stdout: () => {
            /* A start writes nothing these tests read on stdout. */
          },
        },
        version: VERSION,
      }),
    ).then((code) => ({ code, starts, stderr: stderr.join("") }));
  };
  const failingStart = (arguments_: readonly string[]) => start(arguments_);

  it("hands the start nothing new, and a start that succeeds leaves the file empty", async () => {
    const folder = await mkdtemp(join(tmpdir(), "maia-node-error-file-"));
    const errorFile = join(folder, "error.json");
    try {
      const result = await start(
        ["--desktop", "--error-file", errorFile],
        false,
      );

      expect(result.code).toBe(0);
      expect(result.starts).toEqual([
        { io: expect.anything(), version: VERSION },
      ]);
      expect(await readFile(errorFile, "utf8")).toBe("");
    } finally {
      await rm(folder, { force: true, recursive: true });
    }
  });

  it("writes a failed start's JSON error line to the file, owner-only, beside the text on stderr", async () => {
    const folder = await mkdtemp(join(tmpdir(), "maia-node-error-file-"));
    const errorFile = join(folder, "error.json");
    try {
      const result = await failingStart([
        "--profile",
        "work",
        "--error-file",
        errorFile,
      ]);

      expect(result.code).toBe(70);
      expect(result.stderr).toBe(
        `maia-node: ${WRITABLE_PACKAGE}\nRun 'maia-node --help' for usage.\n`,
      );
      expect(JSON.parse(await readFile(errorFile, "utf8"))).toEqual({
        error: {
          code: "path_invalid",
          message: WRITABLE_PACKAGE,
          retryable: false,
        },
        ok: false,
      });
      const written = await stat(errorFile);
      expect(written.mode & 0o777).toBe(0o600);
    } finally {
      await rm(folder, { force: true, recursive: true });
    }
  });

  /** The error of the line a failed start wrote to `--error-file`, and that of its `--json` stderr line. */
  const writtenErrors = async (message: string) => {
    const folder = await mkdtemp(join(tmpdir(), "maia-node-error-file-"));
    const errorFile = join(folder, "error.json");
    try {
      const result = await start(
        ["--json", "--error-file", errorFile],
        true,
        message,
      );
      expect(result.code).toBe(70);
      const line = (text: string) =>
        (JSON.parse(text) as { error: unknown }).error;
      return [line(await readFile(errorFile, "utf8")), line(result.stderr)];
    } finally {
      await rm(folder, { force: true, recursive: true });
    }
  };

  it("cuts a failed start's long message so its error stays one the protocol error schema accepts", async () => {
    const reason = "The local runtime directory could not be prepared: ";
    const errors = await writtenErrors(`${reason}${"x".repeat(1100)}`);

    errors.forEach((error) => {
      const checked = protocolErrorSchema.safeParse(error);
      expect(checked.success).toBe(true);
      const { message } = error as { message: string };
      expect(message).toHaveLength(1024);
      expect(message.startsWith(reason)).toBe(true);
      expect(message.endsWith("...")).toBe(true);
    });
  });

  it("never cuts a long message between the halves of a surrogate pair", async () => {
    const errors = await writtenErrors(
      `${"x".repeat(1020)}${"\u{1F600}".repeat(10)}`,
    );

    errors.forEach((error) => {
      expect(protocolErrorSchema.safeParse(error).success).toBe(true);
      expect((error as { message: string }).message).toBe(
        `${"x".repeat(1020)}...`,
      );
    });
  });

  it("names the code for a failed start with no message", async () => {
    const errors = await writtenErrors("");

    errors.forEach((error) => {
      expect(protocolErrorSchema.safeParse(error).success).toBe(true);
      expect(error).toMatchObject({
        code: "path_invalid",
        message: "path_invalid",
      });
    });
  });

  it("still reports on stderr when the file cannot be created", async () => {
    const result = await failingStart([
      "--json",
      "--error-file",
      join(tmpdir(), "maia-node-missing-folder", "nested", "error.json"),
    ]);

    expect(result.code).toBe(70);
    expect(JSON.parse(result.stderr)).toMatchObject({
      error: { code: "path_invalid", message: WRITABLE_PACKAGE },
      ok: false,
    });
  });

  it("rejects a relative, missing, duplicate or out-of-context error file before startup", () => {
    const invalidArguments = [
      ["--error-file"],
      ["--error-file", "error.json"],
      ["--error-file", "/tmp/a", "--error-file", "/tmp/b"],
      ["help", "--error-file", "/tmp/a"],
      ["--version", "--error-file", "/tmp/a"],
      ["state", "check", "--error-file", "/tmp/a"],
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

  it.each([
    [["--help"], true],
    [["--json", "--help"], true],
    [["--json", "version"], true],
    [["release", "--help"], true],
    [["--json", "release", "--help"], true],
    [["release", "status", "-h", "--json"], true],
    [["release", "status"], false],
    [["--json", "release", "status"], false],
    [["release", "bogus", "--help"], false],
    [["--json", "release", "--help", "--json"], false],
    [["bridge", "--profile", "-h"], false],
    [["help", "--profile", "a"], false],
  ])(
    "decides whether %j prints help or the version alone: %j",
    (arguments_, informational) => {
      expect(isInformationalCommand(arguments_)).toBe(informational);
    },
  );
});
