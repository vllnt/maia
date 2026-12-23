import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";

import {
  channelOf,
  parseArguments,
  profileDirectoryName,
  quarantineValue,
  wakeSocketName,
} from "./desktop-smoke.mjs";

void test("the smoke check takes a disk image, an optional scratch profile and a timeout", () => {
  const options = parseArguments(["--dmg", "out/maia-nightly-macos-arm64.dmg"]);
  assert.match(options.diskImage, /\/out\/maia-nightly-macos-arm64\.dmg$/u);
  assert.equal(options.timeoutSeconds, 300);
  assert.equal(options.profile, undefined);
  assert.deepEqual(
    parseArguments([
      "--dmg",
      "/a.dmg",
      "--profile",
      "smoke-1",
      "--timeout",
      "90",
    ]),
    { diskImage: "/a.dmg", profile: "smoke-1", timeoutSeconds: 90 },
  );
  assert.throws(() => parseArguments([]), /--dmg/u);
  assert.throws(() => parseArguments(["--dmg", "/a.app"]), /--dmg/u);
  assert.throws(
    () => parseArguments(["--dmg", "/a.dmg", "--profile", "../x"]),
    /not a profile name/u,
  );
  assert.throws(
    () => parseArguments(["--dmg", "/a.dmg", "--timeout", "5"]),
    /at least 30/u,
  );
});

void test("the quarantine mark is the one a browser download carries", () => {
  assert.equal(quarantineValue(1_796_400_000.7), "0083;6b12e380;Safari;");
});

void test("the profile folder is the Node's sha256 of uid and profile, 16 hex digits", () => {
  const expected = createHash("sha256")
    .update("501:nightly")
    .digest("hex")
    .slice(0, 16);
  assert.equal(profileDirectoryName(501, "nightly"), expected);
  assert.notEqual(
    profileDirectoryName(501, "nightly"),
    profileDirectoryName(501, "default"),
  );
});

void test("the app's identifier names its channel, profile and Maia home", () => {
  const { channel, home, profile } = channelOf("dev.maia.desktop.nightly");
  assert.deepEqual(
    { channel, home, profile },
    { channel: "nightly", home: ".maia-nightly", profile: "nightly" },
  );
  assert.throws(() => channelOf("com.example.other"), /names no channel/u);
});

void test("the wake socket's name is the one the app binds", () => {
  // apps/desktop/src-tauri/src/shell/single_instance.rs pins the same name.
  assert.equal(
    wakeSocketName(
      "/h/Library/Application Support/dev.maia.desktop.nightly",
      "nightly",
    ),
    "maia-desktop-ca0d0ff779692b28.sock",
  );
});
