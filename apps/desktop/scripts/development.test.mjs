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

import {
  channelNamed,
  channelOverlay,
  readChannels,
} from "./channel-build.mjs";
import {
  development,
  tauriDevelopmentArguments,
  worktreeChannel,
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

void test("development alone enables the Node-executable feature, last before the app's arguments", () => {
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

void test("development's overlay is the worktree's own identity with the Dev look, never an installed channel's", () => {
  const isolation = { name: "one", profile: "dev-one-abc123" };
  const overlay = channelOverlay(worktreeChannel(isolation), {
    app: { windows: [{}] },
  });
  assert.equal(overlay.identifier, "dev.maia.desktop.worktree.dev-one-abc123");
  assert.equal(overlay.productName, "Maia Dev (one)");
  assert.deepEqual(
    overlay.bundle.icon,
    channelOverlay(channelNamed("dev"), { app: { windows: [{}] } }).bundle.icon,
  );
  assert.deepEqual(
    readChannels().filter(
      ({ identifier, productName }) =>
        identifier === overlay.identifier ||
        productName === overlay.productName,
    ),
    [],
  );
  assert.notEqual(
    worktreeChannel({ name: "two", profile: "dev-two-def456" }).identifier,
    overlay.identifier,
  );
});

/** A main checkout and a linked worktree at `root`, in `sandbox`. @param {string} sandbox @param {string} root */
const makeCheckouts = (sandbox, root) => {
  mkdirSync(join(sandbox, "admin"));
  mkdirSync(join(sandbox, "main", ".git"), { recursive: true });
  mkdirSync(root);
  writeFileSync(join(sandbox, "admin", "commondir"), ".\n");
  writeFileSync(join(root, ".git"), "gitdir: ../admin\n");
};

void test("development in a linked worktree serves that worktree's profile under its identity, and the main checkout refuses", () => {
  const sandbox = mkdtempSync(join(tmpdir(), "maia-desktop-dev-"));
  const root = join(sandbox, "worktree");
  const inherited = { ["MAIA_PROFILE"]: "default", ["PATH"]: "/bin" };
  try {
    makeCheckouts(sandbox, root);
    const { channel, environment } = development(inherited, root);
    assert.match(
      String(environment.MAIA_PROFILE),
      /^dev-worktree-[0-9a-f]{6}$/u,
    );
    assert.equal(
      channel.identifier,
      `dev.maia.desktop.worktree.${String(environment.MAIA_PROFILE)}`,
    );
    assert.equal(
      environment.MAIA_HOME,
      join(root, ".cache", "dev", "maia-home"),
    );
    assert.throws(
      () => development(inherited, join(sandbox, "main")),
      /not a linked worktree, so a dev Desktop here would serve your own Node/u,
    );
  } finally {
    rmSync(sandbox, { force: true, recursive: true });
  }
});
