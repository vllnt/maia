import { describe, expect, it } from "vitest";

import { NIGHTLY_1 } from "../../../testing/release-fixture.js";

import { parseReleaseCommandLine } from "./parse.js";

describe("parsing release commands", () => {
  const accepted: readonly (readonly [string, readonly string[], object])[] = [
    [
      "status",
      ["release", "status"],
      { command: "release-status", json: false },
    ],
    [
      "status with json",
      ["release", "--json", "status"],
      { command: "release-status", json: true },
    ],
    [
      "install",
      ["release", "install", "nightly"],
      { command: "release-install", json: false, request: "nightly" },
    ],
    [
      "install from an archive",
      ["release", "install", NIGHTLY_1, "--from", "/bundle/release.tar.gz"],
      {
        archive: "/bundle/release.tar.gz",
        command: "release-install",
        json: false,
        request: NIGHTLY_1,
      },
    ],
  ];
  accepted.forEach(([name, arguments_, expected]) => {
    it(`reads ${name}`, () => {
      expect(parseReleaseCommandLine(arguments_)).toEqual(expected);
    });
  });

  const refused: readonly (readonly [string, readonly string[], string])[] = [
    ["no subcommand", ["release"], "Use one of"],
    ["an unknown subcommand", ["release", "prune"], "Use one of"],
    ["status with an argument", ["release", "status", "x"], "Use one of"],
    ["install with no version", ["release", "install"], "Use one of"],
    [
      "install with extra arguments",
      ["release", "install", "nightly", "x"],
      "release install",
    ],
    [
      "--from with no archive",
      ["release", "install", NIGHTLY_1, "--from"],
      "release install",
    ],
    [
      "--from with a relative archive",
      ["release", "install", NIGHTLY_1, "--from", "release.tar.gz"],
      "absolute path",
    ],
    [
      "--from with a channel name",
      ["release", "install", "canary", "--from", "/bundle/release.tar.gz"],
      "exact version",
    ],
    [
      "--from with an extra argument",
      ["release", "install", NIGHTLY_1, "--from", "/a.tar.gz", "x"],
      "release install",
    ],
    [
      "a version with a path in it",
      ["release", "install", "../x"],
      "release install",
    ],
    ["--json twice", ["release", "status", "--json", "--json"], "only once"],
  ];
  refused.forEach(([name, arguments_, message]) => {
    it(`refuses ${name}`, () => {
      const parsed = parseReleaseCommandLine(arguments_);
      expect(typeof parsed).toBe("string");
      expect(parsed).toContain(message);
    });
  });
});
