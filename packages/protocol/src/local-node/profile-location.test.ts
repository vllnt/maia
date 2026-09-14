import { describe, expect, it } from "vitest";

import { resolveLocalNodeProfileLocation } from "./profile-location.js";

describe("local node profile locations", () => {
  it("resolves deterministic Linux XDG and fallback profile locations", () => {
    const xdg = resolveLocalNodeProfileLocation({
      effectiveUserIdentity: "501",
      platform: "linux",
      profile: "default",
      systemTemporaryDirectory: "/tmp",
      xdgRuntimeDirectory: "/run/user/501",
    });
    const fallback = resolveLocalNodeProfileLocation({
      effectiveUserIdentity: "501",
      platform: "linux",
      profile: "default",
      systemTemporaryDirectory: "/tmp",
      xdgRuntimeDirectory: "relative",
    });

    expect(xdg.profileHash).toBe("9ea85f648b558c6f");
    expect(xdg.runtimeRoot).toBe("/run/user/501/maia");
    expect(xdg.runtimeDirectory).toBe("/run/user/501/maia/9ea85f648b558c6f");
    expect(xdg.connectionDescriptorPath).toBe(
      `${xdg.runtimeDirectory}/connection.json`,
    );
    expect(xdg.controlEndpointAddress).toBe(
      `${xdg.runtimeDirectory}/control.sock`,
    );
    expect(xdg.credentialPath).toBe(`${xdg.runtimeDirectory}/auth.token`);
    expect(xdg.endpointAddress).toBe(`${xdg.runtimeDirectory}/node.sock`);
    expect(xdg.lockPath).toBe(`${xdg.runtimeDirectory}/instance.lock`);
    expect(xdg.transport).toBe("unix");
    expect(fallback.runtimeRoot).toBe("/tmp/maia-501");
  });

  it("resolves deterministic macOS, Windows, and override locations", () => {
    const darwin = resolveLocalNodeProfileLocation({
      effectiveUserIdentity: "501",
      platform: "darwin",
      profile: "work",
      systemTemporaryDirectory: "/var/tmp",
    });
    const windows = resolveLocalNodeProfileLocation({
      effectiveUserIdentity: "alice",
      localApplicationData: "C:\\Users\\alice\\AppData\\Local",
      platform: "win32",
      profile: "default",
      systemTemporaryDirectory: "C:\\Temp",
    });
    const overridden = resolveLocalNodeProfileLocation({
      effectiveUserIdentity: "501",
      platform: "darwin",
      profile: "test",
      runtimeRootOverride: "/private/tmp/injected",
      systemTemporaryDirectory: "/var/tmp",
    });

    expect(darwin.runtimeRoot).toBe("/var/tmp/maia-501");
    expect(windows.runtimeRoot).toBe(
      "C:\\Users\\alice\\AppData\\Local\\Maia\\runtime",
    );
    expect(windows.endpointAddress).toMatch(
      /^\\\\\.\\pipe\\maia-[a-f0-9]{16}$/u,
    );
    expect(windows.controlEndpointAddress).toBe(
      `${windows.endpointAddress}-control`,
    );
    expect(windows.transport).toBe("windows-pipe");
    expect(overridden.runtimeRoot).toBe("/private/tmp/injected");
  });

  it("rejects invalid profiles and unsafe platform roots", () => {
    expect(() =>
      resolveLocalNodeProfileLocation({
        effectiveUserIdentity: "501",
        platform: "linux",
        profile: "../escape",
        systemTemporaryDirectory: "/tmp",
      }),
    ).toThrow(/profile name/u);
    expect(() =>
      resolveLocalNodeProfileLocation({
        effectiveUserIdentity: "alice",
        localApplicationData: "relative",
        platform: "win32",
        profile: "default",
        systemTemporaryDirectory: "C:\\Temp",
      }),
    ).toThrow(/LOCALAPPDATA/u);
    expect(() =>
      resolveLocalNodeProfileLocation({
        effectiveUserIdentity: "501",
        platform: "linux",
        profile: "default",
        runtimeRootOverride: "relative",
        systemTemporaryDirectory: "/tmp",
      }),
    ).toThrow(/runtime root override/u);
  });
});
