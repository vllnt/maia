import { describe, expect, it } from "vitest";

import { NIGHTLY_1, NIGHTLY_2 } from "../../../testing/release-fixture.js";

import { parseReleaseCommandLine } from "./parse.js";

const DIGEST = "c".repeat(64);
const UPDATE_ID = "a".repeat(32);

describe("parsing release commands", () => {
  const accepted: readonly (readonly [string, readonly string[], object])[] = [
    [
      "a preview",
      ["release", "use", "canary", "--profile", "work"],
      {
        command: "release-use",
        confirmation: { kind: "none" },
        json: false,
        profile: "work",
        target: "canary",
      },
    ],
    [
      "a --yes apply",
      ["release", "use", NIGHTLY_1, "--yes", "--profile", "default", "--json"],
      {
        command: "release-use",
        confirmation: { kind: "yes" },
        json: true,
        profile: "default",
        target: NIGHTLY_1,
      },
    ],
    [
      "a --confirm-digest apply",
      [
        "release",
        "use",
        "previous",
        "--profile",
        "default",
        "--confirm-digest",
        DIGEST,
      ],
      {
        command: "release-use",
        confirmation: { digest: DIGEST, kind: "digest" },
        json: false,
        profile: "default",
        target: "previous",
      },
    ],
    [
      "an update preview",
      ["release", "update", "nightly", "--profile", "work"],
      {
        command: "release-update",
        confirmation: { kind: "none" },
        json: false,
        profile: "work",
        request: "nightly",
      },
    ],
    [
      "an update --yes",
      ["release", "update", "canary", "--yes", "--profile", "work", "--json"],
      {
        command: "release-update",
        confirmation: { kind: "yes" },
        json: true,
        profile: "work",
        request: "canary",
      },
    ],
    [
      "an update --confirm-digest",
      [
        "release",
        "update",
        NIGHTLY_2,
        "--profile",
        "work",
        "--confirm-digest",
        `${UPDATE_ID}:${DIGEST}`,
      ],
      {
        command: "release-update",
        confirmation: { digest: DIGEST, id: UPDATE_ID, kind: "id" },
        json: false,
        profile: "work",
        request: NIGHTLY_2,
      },
    ],
    [
      "--confirm as the earlier --confirm-digest",
      [
        "release",
        "use",
        "previous",
        "--profile",
        "default",
        "--confirm",
        DIGEST,
      ],
      {
        command: "release-use",
        confirmation: { digest: DIGEST, kind: "digest" },
        json: false,
        profile: "default",
        target: "previous",
      },
    ],
    [
      "an update --confirm as the earlier --confirm-digest",
      [
        "release",
        "update",
        NIGHTLY_2,
        "--profile",
        "work",
        "--confirm",
        `${UPDATE_ID}:${DIGEST}`,
      ],
      {
        command: "release-update",
        confirmation: { digest: DIGEST, id: UPDATE_ID, kind: "id" },
        json: false,
        profile: "work",
        request: NIGHTLY_2,
      },
    ],
    [
      "a --dry-run preview",
      ["release", "use", "canary", "--profile", "work", "--dry-run"],
      {
        command: "release-use",
        confirmation: { kind: "none" },
        json: false,
        profile: "work",
        target: "canary",
      },
    ],
    [
      "an update --dry-run",
      ["release", "update", "canary", "--profile", "work", "--dry-run"],
      {
        command: "release-update",
        confirmation: { kind: "none" },
        json: false,
        profile: "work",
        request: "canary",
      },
    ],
    [
      "--confirm-stdin, left for standard input",
      ["release", "use", "canary", "--profile", "work", "--confirm-stdin"],
      {
        command: "release-use",
        confirmation: { kind: "none" },
        json: false,
        piped: true,
        profile: "work",
        target: "canary",
      },
    ],
    [
      "an update --confirm-stdin, left for standard input",
      ["release", "update", "canary", "--profile", "work", "--confirm-stdin"],
      {
        command: "release-update",
        confirmation: { kind: "none" },
        json: false,
        piped: true,
        profile: "work",
        request: "canary",
      },
    ],
  ];
  accepted.forEach(([name, arguments_, expected]) => {
    it(`reads ${name}`, () => {
      expect(parseReleaseCommandLine(arguments_)).toEqual(expected);
    });
  });

  const refused: readonly (readonly [string, readonly string[], string])[] = [
    [
      "use with no target",
      ["release", "use", "--profile", "default"],
      "release use",
    ],
    ["use with no profile", ["release", "use", "nightly"], "--profile"],
    [
      "use with a bad profile",
      ["release", "use", "nightly", "--profile", "-x"],
      "Profile names",
    ],
    [
      "--profile with no value",
      ["release", "use", "nightly", "--profile"],
      "requires a value",
    ],
    [
      "--yes and --confirm-digest together",
      [
        "release",
        "use",
        "nightly",
        "--profile",
        "a",
        "--yes",
        "--confirm-digest",
        DIGEST,
      ],
      "Use one of",
    ],
    [
      "a short digest",
      [
        "release",
        "use",
        "nightly",
        "--profile",
        "a",
        "--confirm-digest",
        "abc",
      ],
      "64-character",
    ],
    [
      "a repeated profile",
      ["release", "use", "nightly", "--profile", "a", "--profile", "b"],
      "only once",
    ],
    [
      "a repeated --yes",
      ["release", "use", "nightly", "--profile", "a", "--yes", "--yes"],
      "only once",
    ],
    [
      "an unknown option",
      ["release", "use", "nightly", "--profile", "a", "--force"],
      "Unknown release option",
    ],
    [
      "--dry-run with --yes",
      ["release", "use", "nightly", "--profile", "a", "--dry-run", "--yes"],
      "Use one of '--dry-run', '--confirm-stdin', '--confirm-digest <digest>', '--yes'.",
    ],
    [
      "--confirm-stdin with --yes",
      [
        "release",
        "use",
        "nightly",
        "--profile",
        "a",
        "--confirm-stdin",
        "--yes",
      ],
      "Use one of",
    ],
    [
      "--confirm-stdin with --confirm-digest",
      [
        "release",
        "use",
        "nightly",
        "--profile",
        "a",
        "--confirm-stdin",
        "--confirm-digest",
        DIGEST,
      ],
      "Use one of",
    ],
    [
      "an update --dry-run with --confirm-stdin",
      [
        "release",
        "update",
        "nightly",
        "--profile",
        "a",
        "--dry-run",
        "--confirm-stdin",
      ],
      "Use one of '--dry-run', '--confirm-stdin', '--confirm-digest <id:digest>', '--yes'.",
    ],
    [
      "a repeated --dry-run",
      ["release", "use", "nightly", "--profile", "a", "--dry-run", "--dry-run"],
      "only once",
    ],
    [
      "--confirm and --confirm-digest together",
      [
        "release",
        "use",
        "nightly",
        "--profile",
        "a",
        "--confirm",
        DIGEST,
        "--confirm-digest",
        DIGEST,
      ],
      "only once",
    ],
    [
      "update with no target",
      ["release", "update", "--profile", "default"],
      "release update",
    ],
    ["update with no profile", ["release", "update", "nightly"], "--profile"],
    [
      "update with a bare digest",
      [
        "release",
        "update",
        "nightly",
        "--profile",
        "a",
        "--confirm-digest",
        DIGEST,
      ],
      "<id>:<digest>",
    ],
    [
      "update with --yes and --confirm-digest",
      [
        "release",
        "update",
        "nightly",
        "--profile",
        "a",
        "--yes",
        "--confirm-digest",
        `${UPDATE_ID}:${DIGEST}`,
      ],
      "Use one of",
    ],
    [
      "update with an unknown option",
      ["release", "update", "nightly", "--profile", "a", "--force"],
      "release update",
    ],
  ];
  refused.forEach(([name, arguments_, message]) => {
    it(`refuses ${name}`, () => {
      const parsed = parseReleaseCommandLine(arguments_);
      expect(typeof parsed).toBe("string");
      expect(parsed).toContain(message);
    });
  });
});
