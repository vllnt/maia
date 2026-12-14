import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  assertPrivateInstall,
  findWritableInstallPath,
} from "./gate-install.mjs";

/**
 * A checkout with a private install: every directory 0755, every file 0644,
 * whatever umask the test runs under.
 * @param {(root: string) => void} check
 */
const withInstall = (check) => {
  const root = mkdtempSync(join(tmpdir(), "gate-install-"));
  try {
    const deep = join(root, "node_modules/.pnpm/pkg@1.0.0/node_modules/pkg");
    mkdirSync(deep, { recursive: true });
    mkdirSync(join(root, "packages/agent/dist"), { recursive: true });
    writeFileSync(join(deep, "index.js"), "");
    writeFileSync(join(root, "packages/agent/dist/main.js"), "");
    [
      ".",
      "node_modules",
      "node_modules/.pnpm",
      "node_modules/.pnpm/pkg@1.0.0",
      "node_modules/.pnpm/pkg@1.0.0/node_modules",
      "node_modules/.pnpm/pkg@1.0.0/node_modules/pkg",
      "packages",
      "packages/agent",
      "packages/agent/dist",
    ].forEach((directory) => {
      chmodSync(join(root, directory), 0o755);
    });
    chmodSync(join(deep, "index.js"), 0o644);
    chmodSync(join(root, "packages/agent/dist/main.js"), 0o644);
    check(root);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
};

void test("passes a private install and a checkout with none", () => {
  withInstall((root) => {
    assert.equal(findWritableInstallPath(root, "linux"), undefined);
    assert.doesNotThrow(() => {
      assertPrivateInstall(root, "linux");
    });
    rmSync(join(root, "node_modules"), { recursive: true });
    rmSync(join(root, "packages"), { recursive: true });
    assert.equal(findWritableInstallPath(root, "linux"), undefined);
  });
});

void test("finds a group-writable file deep in the store and names the fix", () => {
  withInstall((root) => {
    chmodSync(
      join(root, "node_modules/.pnpm/pkg@1.0.0/node_modules/pkg/index.js"),
      0o664,
    );
    assert.throws(
      () => {
        assertPrivateInstall(root, "linux");
      },
      {
        message:
          "node_modules/.pnpm/pkg@1.0.0/node_modules/pkg/index.js is writable by group or others, and the Node build refuses such an install after minutes of work. In the checkout, run chmod -R go-w packages/agent node_modules, and install under umask 022.",
      },
    );
  });
});

void test("finds a group- or world-writable directory of the agent package", () => {
  withInstall((root) => {
    chmodSync(join(root, "packages/agent/dist"), 0o775);
    assert.equal(findWritableInstallPath(root, "linux"), "packages/agent/dist");
    chmodSync(join(root, "packages/agent/dist"), 0o757);
    assert.equal(findWritableInstallPath(root, "linux"), "packages/agent/dist");
  });
});

void test("skips links, whose mode means nothing, and Windows", () => {
  withInstall((root) => {
    symlinkSync("../packages/agent", join(root, "node_modules/agent"));
    assert.equal(findWritableInstallPath(root, "linux"), undefined);
    chmodSync(join(root, "packages/agent"), 0o777);
    assert.equal(findWritableInstallPath(root, "win32"), undefined);
  });
});

void test("never scans or names a path through a linked parent", () => {
  withInstall((root) => {
    const outside = mkdtempSync(join(tmpdir(), "gate-install-outside-"));
    try {
      mkdirSync(join(outside, "agent"));
      chmodSync(join(outside, "agent"), 0o775);
      rmSync(join(root, "packages"), { recursive: true });
      symlinkSync(outside, join(root, "packages"));
      assert.equal(findWritableInstallPath(root, "linux"), undefined);
    } finally {
      rmSync(outside, { force: true, recursive: true });
    }
  });
});

void test("the suggested fix never passes through a linked parent", () => {
  withInstall((root) => {
    const outside = mkdtempSync(join(tmpdir(), "gate-install-outside-"));
    try {
      mkdirSync(join(outside, "agent"));
      chmodSync(join(outside, "agent"), 0o775);
      rmSync(join(root, "packages"), { recursive: true });
      symlinkSync(outside, join(root, "packages"));
      chmodSync(join(root, "node_modules"), 0o775);
      const message = (() => {
        try {
          assertPrivateInstall(root, "linux");
          return "";
        } catch (error) {
          return error instanceof Error ? error.message : String(error);
        }
      })();
      assert.match(message, /^node_modules is writable by group or others/u);
      const command = /run (chmod -R go-w [^,]+),/u.exec(message)?.[1];
      assert.equal(command, "chmod -R go-w node_modules");
      spawnSync("sh", ["-c", command], { cwd: root });
      assert.equal(statSync(join(outside, "agent")).mode & 0o777, 0o775);
      assert.equal(statSync(join(root, "node_modules")).mode & 0o777, 0o755);
    } finally {
      rmSync(outside, { force: true, recursive: true });
    }
  });
});
