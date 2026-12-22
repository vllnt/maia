import { Duration } from "effect";
import { describe, expect, it } from "vitest";

import { LOCAL_HOST } from "./command/index.js";
import { SSH_HOST_PATTERN } from "./host/index.js";
import { parseRemoteCommandLine } from "./parse.js";
import { installWith } from "./testing/install-arguments.js";
import { contractArguments } from "./update/index.js";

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

  it("reads the call an updater makes in the install contract", () => {
    const parsed = parseRemoteCommandLine(
      contractArguments({
        drain: { idleWait: Duration.minutes(7), restartBusy: true },
        keep: 3,
        manifest: "/s/maia-node.release.json",
        node: { host: "ubuntu@vps", name: "a", root: "~/.maia-dev/s10" },
        runtime: "/s/node",
      }),
    );
    expect(parsed).toMatchObject({
      command: "install",
      host: "ubuntu@vps",
      json: false,
      keep: 3,
      profile: "default",
      release: "/s/maia-node.release.json",
      root: { kind: "home", segments: [".maia-dev", "s10"] },
      runtime: "/s/node",
    });
    expect(
      typeof parsed === "object" &&
        parsed.command === "install" &&
        parsed.contract !== undefined
        ? {
            idleWait: Duration.toMillis(parsed.contract.idleWait),
            restartBusy: parsed.contract.restartBusy,
          }
        : parsed,
    ).toEqual({ idleWait: 7 * 60_000, restartBusy: true });
    expect(
      parseRemoteCommandLine([
        ...contractArguments({
          drain: { idleWait: Duration.zero, restartBusy: false },
          keep: 3,
          manifest: "/s/maia-node.release.json",
          node: { local: true, name: "a" },
          runtime: "/s/node",
        }),
      ]),
    ).toMatchObject({
      contract: { restartBusy: false },
      host: LOCAL_HOST,
    });
  });

  it("leaves an install by hand outside the install contract", () => {
    expect(
      parseRemoteCommandLine([
        "remote",
        "install",
        "vps",
        "--release",
        "r",
        "--node-runtime",
        "n",
      ]),
    ).not.toHaveProperty("contract");
  });

  it("parses the update kill switch without a host", () => {
    expect(
      parseRemoteCommandLine(["remote", "pause", "--reason", "bad canary"]),
    ).toEqual({ command: "pause", json: false, reason: "bad canary" });
    expect(parseRemoteCommandLine(["remote", "resume", "--json"])).toEqual({
      command: "resume",
      json: true,
    });
    expect(
      parseRemoteCommandLine(["remote", "pause", "--profile", "nightly"]),
    ).toEqual({
      command: "pause",
      json: false,
      profile: "nightly",
      reason: "",
    });
    expect(
      parseRemoteCommandLine(["remote", "resume", "--profile", "../x"]),
    ).toBe("The profile name is invalid.");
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
    expect(
      parseRemoteCommandLine([
        "remote",
        "update",
        "--config",
        "/c/u.json",
        "--profile",
        "nightly",
      ]),
    ).toEqual({
      command: "update",
      config: "/c/u.json",
      json: false,
      profile: "nightly",
    });
    expect(parseRemoteCommandLine(["remote", "update"])).toEqual(
      expect.stringContaining("--config"),
    );
    expect(
      parseRemoteCommandLine(["remote", "update", "vps", "--config", "/c"]),
    ).toEqual(expect.stringContaining("--config"));
  });

  it("parses --repaired with a Node name on the updater command only", () => {
    expect(
      parseRemoteCommandLine([
        "remote",
        "update",
        "--config",
        "/c/u.json",
        "--repaired",
        "a",
      ]),
    ).toEqual({
      command: "update",
      config: "/c/u.json",
      json: false,
      repaired: "a",
    });
    expect(
      parseRemoteCommandLine(["remote", "pause", "--repaired", "a"]),
    ).toEqual(expect.stringContaining("takes"));
  });

  it("takes this machine with --local instead of an SSH host", () => {
    expect(
      parseRemoteCommandLine(["remote", "probe", "--local", "--json"]),
    ).toEqual({
      command: "probe",
      host: LOCAL_HOST,
      json: true,
      profile: "default",
      root: { kind: "home", segments: [".maia"] },
      rootText: "~/.maia",
    });
    expect(
      parseRemoteCommandLine([
        "remote",
        "install",
        "--local",
        "--release",
        "/b/maia-node.release.json",
        "--node-runtime",
        "/b/node",
        "--profile",
        "dogfoodb",
      ]),
    ).toMatchObject({
      command: "install",
      host: LOCAL_HOST,
      profile: "dogfoodb",
    });
    expect(parseRemoteCommandLine(["remote", "rollback", "--local"])).toEqual(
      expect.objectContaining({ command: "rollback", host: LOCAL_HOST }),
    );
    expect(
      parseRemoteCommandLine(["remote", "uninstall", "--local", "--purge"]),
    ).toEqual(expect.objectContaining({ host: LOCAL_HOST, purge: true }));
  });

  it("keeps a host named local an SSH host", () => {
    expect(parseRemoteCommandLine(["remote", "probe", "local"])).toMatchObject({
      host: "local",
    });
    expect(LOCAL_HOST).not.toMatch(SSH_HOST_PATTERN);
  });

  it.each([
    [["remote", "probe", "--local", "vps"], "Name one SSH host"],
    [["remote", "probe", "vps", "--local", "--local"], "may be used once"],
    [["remote", "pause", "--local"], "takes"],
    [["remote", "update", "--config", "/c", "--local"], "--config"],
  ])("refuses %j as a local or SSH target", (argv, message) => {
    expect(parseRemoteCommandLine(argv)).toEqual(
      expect.stringContaining(message),
    );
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
      "remote install needs --node-runtime.",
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
    [installWith("--contract", "2"), "answers install contract 1 only"],
    [installWith("--idle-wait", "5"), "need --contract"],
    [installWith("--restart-busy"), "need --contract"],
    [installWith("--contract", "1", "--idle-wait", "61"), "must be 0-60"],
    [installWith("--contract", "1", "--idle-wait", "-1"), "must be 0-60"],
    [installWith("--contract", "1", "--idle-wait", "1e1"), "must be 0-60"],
    [installWith("--contract", "1", "--restart-busy", "x"), "Name one SSH"],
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
