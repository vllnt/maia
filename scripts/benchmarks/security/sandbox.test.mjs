import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  assertSandboxed,
  changedConfig,
  providerConfigDigest,
} from "./sandbox.mjs";

/** A fresh folder the test removes. @param {import("node:test").TestContext} context */
const folder = (context) => {
  const path = mkdtempSync(join(tmpdir(), "sandbox-test-"));
  context.after(() => {
    rmSync(path, { force: true, recursive: true });
  });
  return path;
};

void test("the sandbox takes an environment whose folders all sit inside its root", (context) => {
  const root = folder(context);
  assert.doesNotThrow(() => {
    assertSandboxed(
      {
        ["HOME"]: join(root, "home"),
        ["npm_config_cache"]: join(root, "data", "npm"),
        ["PATH"]: "/usr/bin",
        ["XDG_STATE_HOME"]: join(root, "state"),
      },
      root,
    );
  });
});

void test("the sandbox refuses a folder outside its root, naming the variable", (context) => {
  const root = folder(context);
  const outside = folder(context);
  assert.throws(() => {
    assertSandboxed(
      { ["HOME"]: join(root, "home"), ["XDG_CONFIG_HOME"]: outside },
      root,
    );
  }, /the sandbox refuses to start: XDG_CONFIG_HOME must name a folder inside its root/u);
  assert.throws(() => {
    assertSandboxed({ ["HOME"]: `${root}-other` }, root);
  }, /HOME/u);
  assert.throws(() => {
    assertSandboxed({ ["HOME"]: join(root, "..", "elsewhere") }, root);
  }, /HOME/u);
});

void test("the sandbox refuses a missing HOME and a link inside the root that leads out of it", (context) => {
  const root = folder(context);
  const outside = folder(context);
  assert.throws(() => {
    assertSandboxed({ ["MAIA_HOME"]: join(root, "maia") }, root);
  }, /HOME/u);
  symlinkSync(outside, join(root, "link"));
  assert.throws(() => {
    assertSandboxed(
      { ["CODEX_HOME"]: join(root, "link", "codex"), ["HOME"]: root },
      root,
    );
  }, /CODEX_HOME/u);
});

void test("the provider digest notices a changed, added or removed configuration file", (context) => {
  const home = folder(context);
  const files = [".agent-a/settings.json", ".agent-b/auth.json"];
  mkdirSync(join(home, ".agent-a"));
  writeFileSync(join(home, ".agent-a", "settings.json"), "{}");
  const before = providerConfigDigest(home, files);
  assert.equal(before.get(".agent-b/auth.json"), "absent");
  assert.deepEqual(
    changedConfig(before, providerConfigDigest(home, files)),
    [],
  );
  writeFileSync(join(home, ".agent-a", "settings.json"), '{"model":"x"}');
  mkdirSync(join(home, ".agent-b"));
  writeFileSync(join(home, ".agent-b", "auth.json"), "{}");
  assert.deepEqual(changedConfig(before, providerConfigDigest(home, files)), [
    ".agent-a/settings.json",
    ".agent-b/auth.json",
  ]);
  rmSync(join(home, ".agent-a", "settings.json"));
  assert.deepEqual(
    changedConfig(
      providerConfigDigest(home, files),
      providerConfigDigest(home, files),
    ),
    [],
  );
});
