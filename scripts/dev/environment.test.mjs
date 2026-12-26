import assert from "node:assert/strict";
import test from "node:test";

import {
  parseDesktopRustToolchain,
  supportsNodeVersion,
} from "./environment.mjs";

void test("accepts exactly the supported Node runtime", () => {
  assert.equal(supportsNodeVersion("24.24.0"), true);
});

void test("rejects every other Node version form", () => {
  assert.equal(supportsNodeVersion("22.23.2"), false);
  assert.equal(supportsNodeVersion("24.18.0"), false);
  assert.equal(supportsNodeVersion("24.19.1"), false);
  assert.equal(supportsNodeVersion("24.20.0"), false);
  // The previous pin, which the December 2026 security release replaces.
  assert.equal(supportsNodeVersion("24.22.1"), false);
  assert.equal(supportsNodeVersion("25.0.0"), false);
  assert.equal(supportsNodeVersion("24.24.0-rc.1"), false);
  assert.equal(supportsNodeVersion("v24.24.0"), false);
  assert.equal(supportsNodeVersion("24.19"), false);
  assert.equal(supportsNodeVersion("24.019.0"), false);
  assert.equal(supportsNodeVersion(" 24.24.0"), false);
  assert.equal(supportsNodeVersion("invalid"), false);
});

void test("parses one exact desktop Rust toolchain", () => {
  assert.deepEqual(
    parseDesktopRustToolchain(
      '[toolchain]\nchannel = "1.97.1"\ncomponents = ["clippy", "rustfmt"]\nprofile = "minimal"\n',
    ),
    {
      channel: "1.97.1",
      components: ["clippy", "rustfmt"],
      profile: "minimal",
    },
  );
});

void test("rejects incomplete or duplicate desktop Rust toolchains", () => {
  assert.throws(
    () => parseDesktopRustToolchain('[toolchain]\nchannel = "stable"\n'),
    /invalid pinned toolchain/u,
  );
  assert.throws(
    () =>
      parseDesktopRustToolchain(
        '[toolchain]\nchannel = "1.97.1"\ncomponents = ["clippy", "clippy"]\nprofile = "minimal"\n',
      ),
    /invalid pinned toolchain/u,
  );
  assert.throws(
    () =>
      parseDesktopRustToolchain(
        '[toolchain]\nchannel = "1.97.1"\nchannel = "stable"\ncomponents = ["clippy", "rustfmt"]\nprofile = "minimal"\n',
      ),
    /invalid pinned toolchain/u,
  );
  assert.throws(
    () =>
      parseDesktopRustToolchain(
        '[toolchain]\nchannel = "1.97.1"\ncomponents = ["clippy", unsafe]\nprofile = "minimal"\n',
      ),
    /invalid pinned toolchain/u,
  );
});
