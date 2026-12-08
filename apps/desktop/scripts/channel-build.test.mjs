import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";
import { URL } from "node:url";

import {
  buildCommitOf,
  channelNamed,
  channelOverlay,
  diskImageName,
  ICON_FILES,
  outputsOf,
  readChannels,
} from "./channel-build.mjs";

/**
 * @typedef {{ app: { windows: Array<Record<string, unknown>> }; identifier: string; productName: string }} TauriConfig
 * @typedef {{ bundle: { icon: Array<string> } }} BundleOverlay
 */

/** @param {string} relative @returns {unknown} */
const readJson = (relative) => {
  const value = /** @type {unknown} */ (
    JSON.parse(readFileSync(new URL(relative, import.meta.url), "utf8"))
  );
  return value;
};

/** @returns {TauriConfig} */
const baseConfig = () =>
  /** @type {TauriConfig} */ (readJson("../src-tauri/tauri.conf.json"));

void test("each channel has its own name, identifier, icons, profile and Maia home", () => {
  const channels = readChannels();
  assert.deepEqual(
    channels.map(({ channel, identifier, productName }) => [
      channel,
      productName,
      identifier,
    ]),
    [
      ["stable", "Maia", "dev.maia.desktop"],
      ["nightly", "Maia Nightly", "dev.maia.desktop.nightly"],
      ["dev", "Maia Dev", "dev.maia.desktop.dev"],
    ],
  );
});

void test("no two channels share a name, identifier, icons, profile or Maia home", () => {
  const channels = readChannels();
  const distinct = /** @type {const} */ ([
    "productName",
    "identifier",
    "icons",
    "profile",
    "home",
  ]).filter(
    (key) => new Set(channels.map((channel) => channel[key])).size !== 3,
  );
  assert.deepEqual(distinct, []);
  const missing = channels
    .flatMap((channel) =>
      ICON_FILES.map((file) => `../src-tauri/${channel.icons}/${file}`),
    )
    .filter((path) => !existsSync(new URL(path, import.meta.url)));
  assert.deepEqual(missing, []);
});

void test("Stable is what tauri.conf.json and the bundle overlay already build", () => {
  const base = baseConfig();
  const bundle = /** @type {BundleOverlay} */ (
    readJson("../src-tauri/tauri.bundle.conf.json")
  );
  const stable = channelNamed("stable");
  assert.equal(base.productName, stable.productName);
  assert.equal(base.identifier, stable.identifier);
  assert.deepEqual(
    bundle.bundle.icon,
    ICON_FILES.map((file) => `${stable.icons}/${file}`),
  );
});

void test("the overlay names the channel's app and signs it ad hoc", () => {
  const base = baseConfig();
  const overlay = channelOverlay(channelNamed("nightly"), base);
  assert.equal(overlay.productName, "Maia Nightly");
  assert.equal(overlay.identifier, "dev.maia.desktop.nightly");
  assert.deepEqual(
    overlay.app.windows.map(({ label, title }) => [label, title]),
    [["main", "Maia Nightly"]],
  );
  assert.equal(overlay.app.windows[0]?.minWidth, base.app.windows[0]?.minWidth);
  assert.deepEqual(overlay.bundle.icon, [
    "icons/nightly/32x32.png",
    "icons/nightly/128x128.png",
    "icons/nightly/128x128@2x.png",
    "icons/nightly/icon.icns",
  ]);
  assert.equal(overlay.bundle.macOS.signingIdentity, "-");
  assert.equal(
    channelOverlay(channelNamed("nightly"), base, {
      signingIdentity: "Developer ID Application: Example (TEAM123456)",
    }).bundle.macOS.signingIdentity,
    "Developer ID Application: Example (TEAM123456)",
  );
});

void test("the overlay gives the app the version the build names, and keeps the repository's otherwise", () => {
  const base = baseConfig();
  const nightly = channelNamed("nightly");
  assert.equal(
    channelOverlay(nightly, base, { version: "0.1.0-canary.195" }).version,
    "0.1.0-canary.195",
  );
  assert.equal("version" in channelOverlay(nightly, base), false);
});

void test("the build records the commit it names, else the release's source revision, else none", () => {
  const commit = "0123456789abcdef0123456789abcdef01234567";
  const release = "fedcba9876543210fedcba9876543210fedcba98";
  assert.equal(
    buildCommitOf({
      ["MAIA_DESKTOP_BUILD_COMMIT"]: commit,
      ["MAIA_SOURCE_REVISION"]: release,
    }),
    commit,
  );
  assert.equal(buildCommitOf({ ["MAIA_SOURCE_REVISION"]: release }), release);
  assert.equal(
    buildCommitOf({ ["MAIA_DESKTOP_BUILD_COMMIT"]: " " }),
    undefined,
  );
  assert.equal(buildCommitOf({}), undefined);
});

void test("the build leaves the app and the disk image the release publishes", () => {
  const nightly = channelNamed("nightly");
  assert.equal(diskImageName(nightly), "maia-nightly-macos-arm64.dmg");
  const { app, diskImage } = outputsOf(nightly);
  assert.match(
    app,
    /src-tauri\/target\/release\/bundle\/macos\/Maia Nightly\.app$/u,
  );
  assert.match(
    diskImage,
    /src-tauri\/target\/release\/bundle\/dmg\/maia-nightly-macos-arm64\.dmg$/u,
  );
  assert.throws(() => channelNamed("beta"), /Unknown channel 'beta'/u);
});

void test("build:nightly and build:stable run the channel build", () => {
  const { scripts } = /** @type {{ scripts: Record<string, string> }} */ (
    readJson("../package.json")
  );
  assert.equal(
    scripts["build:nightly"],
    "node scripts/channel-build.mjs nightly",
  );
  assert.equal(
    scripts["build:stable"],
    "node scripts/channel-build.mjs stable",
  );
});
