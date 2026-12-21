import { describe, expect, it as test } from "vitest";

import { parseServiceCommandLine } from "./parse.js";

const DIGEST = "a".repeat(64);

describe("parsing service commands", () => {
  test.each([
    [
      "show with the default profile",
      ["service", "show"],
      {
        command: "show",
        confirmation: { kind: "none" },
        json: false,
        profile: "default",
      },
    ],
    [
      "show as JSON for a named profile",
      ["service", "show", "--json", "--profile", "work.v2"],
      {
        command: "show",
        confirmation: { kind: "none" },
        json: true,
        profile: "work.v2",
      },
    ],
    [
      "start as JSON for a named profile",
      ["service", "start", "--profile", "work", "--json"],
      {
        command: "start",
        confirmation: { kind: "none" },
        json: true,
        profile: "work",
      },
    ],
    [
      "install without a confirmation as a preview",
      ["service", "install"],
      {
        command: "install",
        confirmation: { kind: "none" },
        json: false,
        profile: "default",
      },
    ],
    [
      "install --dry-run as a preview",
      ["service", "install", "--dry-run", "--json"],
      {
        command: "install",
        confirmation: { kind: "none" },
        json: true,
        profile: "default",
      },
    ],
    [
      "install --yes",
      ["service", "install", "--profile", "work", "--yes"],
      {
        command: "install",
        confirmation: { kind: "yes" },
        json: false,
        profile: "work",
      },
    ],
    [
      "install --updater",
      ["service", "install", "--updater", "--yes"],
      {
        command: "install",
        confirmation: { kind: "yes" },
        json: false,
        profile: "default",
        updater: true,
      },
    ],
    [
      "remove with a previewed digest",
      ["service", "remove", "--confirm-digest", DIGEST],
      {
        command: "remove",
        confirmation: { digest: DIGEST, kind: "digest" },
        json: false,
        profile: "default",
      },
    ],
  ])("reads %s", (_name, arguments_, expected) => {
    expect(parseServiceCommandLine(arguments_)).toEqual(expected);
  });

  test.each([
    ["no subcommand", ["service"]],
    ["an unknown subcommand", ["service", "restart"]],
    ["a confirmation for start", ["service", "start", "--yes"]],
    ["an unknown option", ["service", "install", "--force"]],
    ["a positional argument", ["service", "show", "default"]],
    ["an option given twice", ["service", "install", "--yes", "--yes"]],
    ["a profile without a value", ["service", "show", "--profile"]],
    ["a profile that is a path", ["service", "show", "--profile", "../x"]],
    ["two confirmations", ["service", "install", "--yes", "--dry-run"]],
    [
      "a digest with --yes",
      ["service", "remove", "--yes", "--confirm-digest", DIGEST],
    ],
    [
      "a digest that is not one",
      ["service", "install", "--confirm-digest", "abc"],
    ],
    ["a confirmation for show", ["service", "show", "--yes"]],
    ["a preview flag for show", ["service", "show", "--dry-run"]],
    ["--updater for remove", ["service", "remove", "--updater", "--yes"]],
  ])("refuses %s", (_name, arguments_) => {
    expect(typeof parseServiceCommandLine(arguments_)).toBe("string");
  });

  test("never echoes a control character from an unknown option", () => {
    expect(
      parseServiceCommandLine(["service", "show", "--\u001B[31m"]),
    ).not.toContain("\u001B");
  });
});
