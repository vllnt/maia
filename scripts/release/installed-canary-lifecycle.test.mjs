import assert from "node:assert/strict";
import { join } from "node:path";
import process from "node:process";
import test from "node:test";

import {
  installedCanaryPaths,
  parseLifecycleJson,
} from "./installed-canary-lifecycle.mjs";

void test("derives only normalized installed package entrypoints", () => {
  const root = join(process.cwd(), "fixture");
  assert.deepEqual(installedCanaryPaths(root), {
    cli: join(
      root,
      "node_modules",
      "@maiaos",
      "cli",
      "dist",
      "bin",
      "maia.mjs",
    ),
    node: join(
      root,
      "node_modules",
      "@maiaos",
      "node",
      "dist",
      "bin",
      "maia-node.mjs",
    ),
    root,
    sdk: join(root, "node_modules", "@maiaos", "sdk", "dist", "node.js"),
  });
  assert.throws(
    () => installedCanaryPaths("relative"),
    /absolute and normalized/u,
  );
});

void test("accepts bounded object JSON and rejects invalid lifecycle output", () => {
  assert.deepEqual(parseLifecycleJson('{"ok":true}', "fixture"), { ok: true });
  assert.throws(() => parseLifecycleJson("[]", "fixture"), /bounded JSON/u);
  assert.throws(
    () => parseLifecycleJson("not-json", "fixture"),
    /bounded JSON/u,
  );
  assert.throws(
    () => parseLifecycleJson(`{"value":"${"x".repeat(70 * 1024)}"}`, "fixture"),
    /output bound/u,
  );
});
