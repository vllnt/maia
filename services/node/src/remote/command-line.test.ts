import { describe, expect, it } from "vitest";

import { parseRemoteCommandLine } from "./command-line.js";

describe("remote command line", () => {
  it("defaults the root to ~/.maia and the profile to default", () => {
    expect(parseRemoteCommandLine(["remote", "probe", "node-a"])).toEqual({
      command: "probe",
      host: "node-a",
      json: false,
      profile: "default",
      root: { kind: "home", segments: [".maia"] },
      rootText: "~/.maia",
    });
  });

  it("parses an install with every option", () => {
    expect(
      parseRemoteCommandLine([
        "remote",
        "install",
        "ubuntu@vps",
        "--release",
        "/b/maia-node.release.json",
        "--node-runtime",
        "/b/node",
        "--root",
        "~/.maia-dev/s10",
        "--profile",
        "dev-s10",
        "--keep",
        "4",
        "--json",
      ]),
    ).toMatchObject({
      command: "install",
      host: "ubuntu@vps",
      json: true,
      keep: 4,
      profile: "dev-s10",
      release: "/b/maia-node.release.json",
      root: { kind: "home", segments: [".maia-dev", "s10"] },
      runtime: "/b/node",
    });
  });

  it("parses the update kill switch without a host", () => {
    expect(
      parseRemoteCommandLine(["remote", "pause", "--reason", "bad canary"]),
    ).toEqual({ command: "pause", json: false, reason: "bad canary" });
    expect(parseRemoteCommandLine(["remote", "resume", "--json"])).toEqual({
      command: "resume",
      json: true,
    });
    expect(parseRemoteCommandLine(["remote", "resume", "vps"])).toEqual(
      expect.stringContaining("takes"),
    );
    expect(
      parseRemoteCommandLine(["remote", "resume", "--reason", "x"]),
    ).toEqual(expect.stringContaining("takes"));
  });

  it("parses the updater tick and refuses a missing config or a host", () => {
    expect(
      parseRemoteCommandLine([
        "remote",
        "update",
        "--config",
        "/c/u.json",
        "--json",
      ]),
    ).toEqual({ command: "update", config: "/c/u.json", json: true });
    expect(parseRemoteCommandLine(["remote", "update"])).toEqual(
      expect.stringContaining("--config"),
    );
    expect(
      parseRemoteCommandLine(["remote", "update", "vps", "--config", "/c"]),
    ).toEqual(expect.stringContaining("--config"));
  });

  it("parses the bridge with its profile", () => {
    expect(parseRemoteCommandLine(["bridge", "--profile", "dev-s10"])).toEqual({
      command: "bridge",
      profile: "dev-s10",
    });
    expect(parseRemoteCommandLine(["bridge"])).toEqual({
      command: "bridge",
      profile: "default",
    });
  });

  it.each([
    [["remote"], "Use remote probe"],
    [["remote", "erase", "vps"], "Use remote probe"],
    [["remote", "probe"], "Name one SSH host"],
    [["remote", "probe", "-oProxyCommand=sh"], "Name one SSH host"],
    [["remote", "probe", "a", "b"], "Name one SSH host"],
    [["remote", "probe", "vps", "--root", "/etc/../x"], "The root must be"],
    [["remote", "probe", "vps", "--root", "~"], "The root must be"],
    [
      ["remote", "probe", "vps", "--profile", "../x"],
      "profile name is invalid",
    ],
    [["remote", "probe", "vps", "--purge"], "does not apply to remote probe"],
    [["remote", "probe", "vps", "--release", "r"], "together"],
    [
      ["remote", "install", "vps", "--release", "r"],
      "needs --release and --node-runtime",
    ],
    [
      [
        "remote",
        "install",
        "vps",
        "--release",
        "r",
        "--node-runtime",
        "n",
        "--keep",
        "1",
      ],
      "--keep must be",
    ],
    [["remote", "rollback", "vps", "--json", "--json"], "may be used once"],
    [["remote", "uninstall", "vps", "--root"], "requires a value"],
    [["remote", "uninstall", "vps", "--force"], "Unknown option"],
    [["bridge", "--profile", "a", "extra"], "Usage: maia-node bridge"],
    [
      ["remote", "probe", "vps", ...Array.from({ length: 20 }, () => "--json")],
      "Too many",
    ],
  ])("refuses %j", (argv, message) => {
    expect(parseRemoteCommandLine(argv)).toEqual(
      expect.stringContaining(message),
    );
  });
});
