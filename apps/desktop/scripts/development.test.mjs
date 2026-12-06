import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { URL } from "node:url";

import { channelNamed, channelOverlay } from "./channel-build.mjs";
import {
  developmentEnvironment,
  tauriDevelopmentArguments,
} from "./development.mjs";

const overlay = "/tmp/dev.conf.json";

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
  assert.equal(tauriDevelopmentArguments([], overlay)[3], "--no-dev-server");
});

void test("development trusts no origin the release build does not", () => {
  assert.deepEqual(
    configuration.app.security.devCsp,
    configuration.app.security.csp,
  );
});

void test("development runs as the Dev channel and alone enables the Node-executable feature, last before the app's arguments", () => {
  assert.deepEqual(tauriDevelopmentArguments(["--verbose"], overlay), [
    "exec",
    "tauri",
    "dev",
    "--no-dev-server",
    "--config",
    overlay,
    "--verbose",
    "--features",
    "dev-node-executable",
  ]);
  assert.deepEqual(
    tauriDevelopmentArguments(["--no-watch", "--", "--app"], overlay),
    [
      "exec",
      "tauri",
      "dev",
      "--no-dev-server",
      "--config",
      overlay,
      "--no-watch",
      "--features",
      "dev-node-executable",
      "--",
      "--app",
    ],
  );
});

void test("development's overlay is the Dev channel's name and identifier", () => {
  const development = channelOverlay(channelNamed("dev"), {
    app: { windows: [{}] },
  });
  assert.equal(development.identifier, "dev.maia.desktop.dev");
  assert.equal(development.productName, "Maia Dev");
});

void test("development in a linked worktree serves that worktree's profile, and the main checkout refuses", () => {
  const sandbox = mkdtempSync(join(tmpdir(), "maia-desktop-dev-"));
  const root = join(sandbox, "worktree");
  const inherited = { ["MAIA_PROFILE"]: "default", ["PATH"]: "/bin" };
  try {
    mkdirSync(join(sandbox, "admin"));
    mkdirSync(join(sandbox, "main", ".git"), { recursive: true });
    mkdirSync(root);
    writeFileSync(join(sandbox, "admin", "commondir"), ".\n");
    writeFileSync(join(root, ".git"), "gitdir: ../admin\n");
    const environment = developmentEnvironment(inherited, root);
    assert.match(
      String(environment.MAIA_PROFILE),
      /^dev-worktree-[0-9a-f]{6}$/u,
    );
    assert.equal(
      environment.MAIA_HOME,
      join(root, ".cache", "dev", "maia-home"),
    );
    assert.throws(
      () => developmentEnvironment(inherited, join(sandbox, "main")),
      /not a linked worktree, so a dev Desktop here would serve your own Node/u,
    );
  } finally {
    rmSync(sandbox, { force: true, recursive: true });
  }
});
