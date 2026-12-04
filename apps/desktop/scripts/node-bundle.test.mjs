import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { URL } from "node:url";

import {
  BUNDLE_FILES,
  bundleManifest,
  pnpmShim,
  TREE_RUNTIME,
} from "./node-bundle.mjs";

void test("the manifest names the version and every part, inside the bundle", () => {
  assert.deepEqual(bundleManifest("0.1.0-canary.90"), {
    archive: "release.tar.gz",
    installer: "installer/maia-node.mjs",
    interpreter: "runtime/bin/node",
    runtime: "runtime/node",
    schema: "maia.desktop-node-bundle/v1",
    version: "0.1.0-canary.90",
  });
  assert.equal(TREE_RUNTIME, "runtime/bin/node");
});

void test("the app carries exactly the files the build writes", () => {
  const overlay =
    /** @type {{ bundle: { resources: Record<string, string> } }} */ (
      JSON.parse(
        readFileSync(
          new URL("../src-tauri/tauri.bundle.conf.json", import.meta.url),
          "utf8",
        ),
      )
    );
  const files = Object.values(BUNDLE_FILES).toSorted();
  assert.deepEqual(
    Object.entries(overlay.bundle.resources).toSorted(),
    files.map((file) => [`target/node-bundle/${file}`, `node-bundle/${file}`]),
  );
});

void test("the pnpm shim runs the build's own pnpm", () => {
  assert.equal(
    pnpmShim("/opt/node/bin/node", "/opt/pnpm/bin/pnpm.cjs"),
    "#!/bin/sh\nexec '/opt/node/bin/node' '/opt/pnpm/bin/pnpm.cjs' \"$@\"\n",
  );
  assert.equal(
    pnpmShim("/opt/node/bin/node", "/opt/pnpm/pnpm-native"),
    "#!/bin/sh\nexec '/opt/pnpm/pnpm-native' \"$@\"\n",
  );
});
