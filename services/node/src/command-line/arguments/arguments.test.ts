import { LOCAL_NODE_MAX_PROFILE_LENGTH } from "@maiaos/protocol/node-profile";
import { describe, expect, it } from "vitest";

import {
  createHarness,
  expectInvalidWithoutStartup,
  VERSION,
} from "../../testing/command-line-harness.js";
import { selectProfile } from "../profile-name/index.js";

import {
  isInformationalCommand,
  ownProfileOption,
  refusesOwnCommandLine,
  writeInvalidProfile,
} from "./arguments.js";

describe("maia-node start", () => {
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

describe("maia-node group help only in its exact shapes", () => {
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
