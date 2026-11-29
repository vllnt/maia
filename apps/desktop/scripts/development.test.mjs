import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { URL } from "node:url";

import { tauriDevelopmentArguments } from "./development.mjs";

const configuration =
  /** @type {{ app: { security: Record<string, unknown> }; build: Record<string, unknown> }} */ (
    JSON.parse(
      readFileSync(
        new URL("../src-tauri/tauri.conf.json", import.meta.url),
        "utf8",
      ),
    )
  );

void test("development waits for the built web export and serves it from no listener", () => {
  assert.deepEqual(configuration.build.beforeDevCommand, {
    script: "pnpm build:renderer",
    wait: true,
  });
  assert.equal(configuration.build.devUrl, undefined);
  assert.equal(tauriDevelopmentArguments([])[3], "--no-dev-server");
});

void test("development trusts no origin the release build does not", () => {
  assert.deepEqual(
    configuration.app.security.devCsp,
    configuration.app.security.csp,
  );
});

void test("development alone enables the Node-executable feature, last before the app's arguments", () => {
  assert.deepEqual(tauriDevelopmentArguments(["--verbose"]), [
    "exec",
    "tauri",
    "dev",
    "--no-dev-server",
    "--verbose",
    "--features",
    "dev-node-executable",
  ]);
  assert.deepEqual(tauriDevelopmentArguments(["--no-watch", "--", "--app"]), [
    "exec",
    "tauri",
    "dev",
    "--no-dev-server",
    "--no-watch",
    "--features",
    "dev-node-executable",
    "--",
    "--app",
  ]);
});
