import { LOCAL_NODE_MAX_PROFILE_LENGTH } from "@maiaos/protocol/node-profile";
import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import type { RunDesktopNodeOptions } from "../application/index.js";
import {
  createHarness,
  expectInvalidWithoutStartup,
  VERSION,
} from "../testing/command-line-harness.js";

import { ownProfileOption } from "./arguments/index.js";
import { runNodeCli } from "./node-cli.js";
import { selectProfile } from "./profile-name/index.js";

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
});

describe("maia-node remote and bridge commands", () => {
  it.each([
    [["remote", "probe"]],
    [["remote", "install", "vps", "--release", "r"]],
    [["bridge", "--profile", "../x"]],
  ])("rejects %j as usage before touching a host", (arguments_) => {
    expectInvalidWithoutStartup([...arguments_, "--json"]);
  });
});
