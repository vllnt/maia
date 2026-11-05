import { it as effectIt } from "@effect/vitest";
import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect, it, vi } from "vitest";

import { LOCAL_HOST } from "./command/index.js";
import { logsFor, parseRemoteCommandLine } from "./command-line.js";
import { SSH_HOST_PATTERN } from "./host/index.js";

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

const capture = () => {
  const out = { stderr: "", stdout: "" };
  return {
    io: {
      stderr: (text: string) => {
        out.stderr += text;
      },
      stdout: (text: string) => {
        out.stdout += text;
      },
    },
    out,
  };
};

describe("remote command log lines", () => {
  effectIt.effect(
    "writes one UTC-timed line per entry to stderr in text mode",
    () =>
      Effect.gen(function* () {
        const { io, out } = capture();
        yield* TestClock.adjust("1 second");
        yield* Effect.logInfo("step=drain state=start").pipe(
          Effect.provide(logsFor(false, io)),
        );
        expect(out.stderr).toBe(
          "1970-01-01T00:00:01.000Z step=drain state=start\n",
        );
        expect(out.stdout).toBe("");
      }),
  );

  effectIt.live(
    "writes nothing anywhere in --json mode, not even the default logger",
    () =>
      Effect.gen(function* () {
        const { io, out } = capture();
        const printed = [
          vi.spyOn(globalThis.console, "log"),
          vi.spyOn(globalThis.console, "info"),
        ];
        const count = () =>
          printed.reduce((total, spy) => total + spy.mock.calls.length, 0);
        try {
          // Control: without the layer, Effect's default logger prints.
          yield* Effect.logInfo("control");
          expect(count()).toBe(1);
          printed.forEach((spy) => spy.mockClear());
          yield* Effect.logInfo("step=drain state=start").pipe(
            Effect.provide(logsFor(true, io)),
          );
          expect(count()).toBe(0);
        } finally {
          printed.forEach((spy) => {
            spy.mockRestore();
          });
        }
        expect(out).toEqual({ stderr: "", stdout: "" });
      }),
  );
});
