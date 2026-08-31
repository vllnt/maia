import assert from "node:assert/strict";
import test from "node:test";

import { resolveLocalNodeProfileLocation } from "./index.js";

void test("resolves deterministic Linux XDG and fallback profile locations", () => {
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

  assert.equal(xdg.profileHash, "9ea85f648b558c6f");
  assert.equal(xdg.runtimeRoot, "/run/user/501/maia");
  assert.equal(xdg.runtimeDirectory, "/run/user/501/maia/9ea85f648b558c6f");
  assert.equal(
    xdg.connectionDescriptorPath,
    `${xdg.runtimeDirectory}/connection.json`,
  );
  assert.equal(
    xdg.controlEndpointAddress,
    `${xdg.runtimeDirectory}/control.sock`,
  );
  assert.equal(xdg.credentialPath, `${xdg.runtimeDirectory}/auth.token`);
  assert.equal(xdg.endpointAddress, `${xdg.runtimeDirectory}/node.sock`);
  assert.equal(xdg.lockPath, `${xdg.runtimeDirectory}/instance.lock`);
  assert.equal(xdg.transport, "unix");
  assert.equal(fallback.runtimeRoot, "/tmp/maia-501");
});

void test("resolves deterministic macOS, Windows, and override locations", () => {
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

  assert.equal(darwin.runtimeRoot, "/var/tmp/maia-501");
  assert.equal(
    windows.runtimeRoot,
    "C:\\Users\\alice\\AppData\\Local\\Maia\\runtime",
  );
  assert.match(windows.endpointAddress, /^\\\\\.\\pipe\\maia-[a-f0-9]{16}$/u);
  assert.equal(
    windows.controlEndpointAddress,
    `${windows.endpointAddress}-control`,
  );
  assert.equal(windows.transport, "windows-pipe");
  assert.equal(overridden.runtimeRoot, "/private/tmp/injected");
});

void test("rejects invalid profiles and unsafe platform roots", () => {
  assert.throws(
    () =>
      resolveLocalNodeProfileLocation({
        effectiveUserIdentity: "501",
        platform: "linux",
        profile: "../escape",
        systemTemporaryDirectory: "/tmp",
      }),
    /profile name/u,
  );
  assert.throws(
    () =>
      resolveLocalNodeProfileLocation({
        effectiveUserIdentity: "alice",
        localApplicationData: "relative",
        platform: "win32",
        profile: "default",
        systemTemporaryDirectory: "C:\\Temp",
      }),
    /LOCALAPPDATA/u,
  );
  assert.throws(
    () =>
      resolveLocalNodeProfileLocation({
        effectiveUserIdentity: "501",
        platform: "linux",
        profile: "default",
        runtimeRootOverride: "relative",
        systemTemporaryDirectory: "/tmp",
      }),
    /runtime root override/u,
  );
});
