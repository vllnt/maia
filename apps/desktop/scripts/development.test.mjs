import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  desktopDevelopmentConfiguration,
  parseDesktopDevelopmentArguments,
  parseDesktopDevelopmentPort,
  tauriDevelopmentArguments,
  worktreeDesktopDevelopmentPort,
} from "./development.mjs";

void test("derives one stable bounded development port per worktree", (context) => {
  const first = mkdtempSync(join(tmpdir(), "maia-desktop-first-"));
  const second = mkdtempSync(join(tmpdir(), "maia-desktop-second-"));
  context.after(() => {
    rmSync(first, { force: true, recursive: true });
    rmSync(second, { force: true, recursive: true });
  });

  const firstPort = worktreeDesktopDevelopmentPort(first);
  const secondPort = worktreeDesktopDevelopmentPort(second);
  assert.equal(firstPort, worktreeDesktopDevelopmentPort(realpathSync(first)));
  [firstPort, secondPort].forEach((port) => {
    assert.ok(port >= 20_000 && port <= 29_999 && port % 100 === 0);
  });
});

void test("accepts only explicit non-privileged TCP ports", () => {
  assert.equal(parseDesktopDevelopmentPort("1420"), 1420);
  assert.equal(parseDesktopDevelopmentPort("65535"), 65_535);
  ["0", "1023", "65536", "12.5", "1e4", " 1420", ""].forEach((value) => {
    assert.throws(() => parseDesktopDevelopmentPort(value), /1024 to 65535/u);
  });
});

void test("scopes the development server and CSP to the exact loopback port", () => {
  const configuration = desktopDevelopmentConfiguration(24_680);
  assert.deepEqual(configuration.build, {
    beforeDevCommand:
      "pnpm --filter @maiaos/client exec expo start --web --localhost --port 24680",
    devUrl: "http://localhost:24680",
  });
  assert.match(
    configuration.app.security.devCsp,
    /http:\/\/localhost:24680 ws:\/\/localhost:24680/u,
  );
  assert.match(
    configuration.app.security.devCsp,
    /connect-src 'self' data: ipc: http:\/\/ipc\.localhost http:\/\/localhost:24680 ws:\/\/localhost:24680 wss:\/\/ai-gateway\.vercel\.sh/u,
  );
  assert.doesNotMatch(configuration.app.security.devCsp, /0\.0\.0\.0|\*/u);
  assert.match(configuration.app.security.devCsp, /frame-src 'none'/u);
});

void test("removes one validated port option before forwarding Tauri arguments", () => {
  assert.deepEqual(
    parseDesktopDevelopmentArguments(["--verbose", "--port", "24680"]),
    { port: 24_680, tauriArguments: ["--verbose"] },
  );
  assert.deepEqual(parseDesktopDevelopmentArguments(["--no-watch"]), {
    port: undefined,
    tauriArguments: ["--no-watch"],
  });
  assert.throws(
    () => parseDesktopDevelopmentArguments(["--port"]),
    /requires a value/u,
  );
  assert.throws(
    () =>
      parseDesktopDevelopmentArguments(["--port", "24680", "--port", "24681"]),
    /at most one/u,
  );
});

void test("development alone enables the Node-executable feature, ahead of the config", () => {
  const configuration = desktopDevelopmentConfiguration(24_680);
  assert.deepEqual(tauriDevelopmentArguments(configuration, ["--verbose"]), [
    "exec",
    "tauri",
    "dev",
    "--features",
    "dev-node-executable",
    "--config",
    JSON.stringify(configuration),
    "--verbose",
  ]);
});
