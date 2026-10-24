import { describe, expect, it } from "vitest";

import {
  hardContainmentTarget,
  nativeHostPlatformFor,
  nativeHostPlatformForTarget,
} from "./platform.js";

describe("native host platforms", () => {
  it("pairs each supported machine with its helper and containment", () => {
    expect(nativeHostPlatformFor("darwin", "arm64")).toMatchObject({
      containment: "cooperative",
      posixHelper: true,
      targetTriple: "darwin-arm64",
    });
    expect(nativeHostPlatformFor("linux", "x64")).toMatchObject({
      containment: "hard",
      posixHelper: true,
      targetTriple: "linux-x64",
    });
    expect(nativeHostPlatformFor("win32", "x64")).toMatchObject({
      containment: "hard",
      posixHelper: false,
      vendorIntegrations: false,
    });
    expect(nativeHostPlatformFor("linux", "arm64")).toBeUndefined();
    expect(nativeHostPlatformFor("darwin", "x64")).toBeUndefined();
  });

  it("names the Keychain tool on macOS and no secret-store tool elsewhere", () => {
    expect(nativeHostPlatformFor("darwin", "arm64")?.securityTool).toEqual({
      adapterVersion: "apple-security-v1",
      path: "/usr/bin/security",
    });
    expect(nativeHostPlatformFor("linux", "x64")?.securityTool).toBeUndefined();
    expect(nativeHostPlatformFor("win32", "x64")?.securityTool).toBeUndefined();
  });

  it("names the credentials tool on Linux alone", () => {
    expect(nativeHostPlatformFor("linux", "x64")?.credsTool).toEqual({
      adapterVersion: "linux-systemd-creds-v1",
      path: "/usr/bin/systemd-creds",
    });
    expect(nativeHostPlatformFor("darwin", "arm64")?.credsTool).toBeUndefined();
    expect(nativeHostPlatformFor("win32", "x64")?.credsTool).toBeUndefined();
  });

  it("matches a helper target to the running machine only", () => {
    const linux = { architecture: "x64", platform: "linux" } as const;
    expect(nativeHostPlatformForTarget("linux-x64", linux)?.targetTriple).toBe(
      "linux-x64",
    );
    expect(nativeHostPlatformForTarget("darwin-arm64", linux)).toBeUndefined();
  });

  it("grants hard containment only to a target whose row is hard", () => {
    expect(hardContainmentTarget("linux-x64")).toBe(true);
    expect(hardContainmentTarget("win32-x64")).toBe(true);
    expect(hardContainmentTarget("darwin-arm64")).toBe(false);
    // linux-arm64 has a protocol identifier but no helper build yet.
    expect(hardContainmentTarget("linux-arm64")).toBe(false);
  });
});
