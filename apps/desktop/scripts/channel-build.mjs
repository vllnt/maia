import { spawnSync } from "node:child_process";
import console from "node:console";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { BUNDLE_DIRECTORY, BUNDLE_FILES } from "./node-bundle.mjs";

/**
 * Builds one release channel's app and disk image: `pnpm --filter
 * @maiaos/desktop build:nightly` (or `build:stable`). The channel's name,
 * bundle identifier and icons come from `src-tauri/channels.json`, the one
 * file the shell also reads for the channel's profile and Maia home. It
 * bundles the Node first (`MAIA_DESKTOP_NODE_RELEASE` picks the release, as
 * for `build:app`) and signs with `APPLE_SIGNING_IDENTITY`, ad hoc (`-`)
 * when unset: Apple silicon opens no unsigned downloaded app. The app takes
 * the bundled Node's release as its version, and records the commit
 * `MAIA_DESKTOP_BUILD_COMMIT` names, else the release's `MAIA_SOURCE_REVISION`,
 * so About shows both. The disk image folder keeps the one image this build
 * made.
 *
 * @typedef {Readonly<{ channel: string; productName: string; identifier: string; profile: string; home: string; icons: string }>} Channel
 * @typedef {{ app: { windows: Array<Record<string, unknown>> }; bundle: { icon: Array<string>; macOS: { signingIdentity: string } }; identifier: string; productName: string; version?: string }} Overlay
 */

const desktopRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const tauriRoot = join(desktopRoot, "src-tauri");

export const CHANNELS_SCHEMA = "maia.desktop-channels/v1";

/** The icon files a macOS bundle names, inside a channel's icon folder. */
export const ICON_FILES = Object.freeze([
  "32x32.png",
  "128x128.png",
  "128x128@2x.png",
  "icon.icns",
]);

/** @returns {ReadonlyArray<Channel>} */
export const readChannels = () => {
  const table = /** @type {{ schema?: unknown; channels?: unknown }} */ (
    JSON.parse(readFileSync(join(tauriRoot, "channels.json"), "utf8"))
  );
  if (table.schema !== CHANNELS_SCHEMA || !Array.isArray(table.channels)) {
    throw new Error(`channels.json is not ${CHANNELS_SCHEMA}.`);
  }
  const channels = /** @type {unknown} */ (table.channels);
  return /** @type {ReadonlyArray<Channel>} */ (channels);
};

/** @param {string} name */
export const channelNamed = (name) => {
  const channel = readChannels().find((entry) => entry.channel === name);
  if (channel === undefined) {
    throw new Error(
      `Unknown channel '${name}'; channels.json lists ${readChannels()
        .map((entry) => entry.channel)
        .join(", ")}.`,
    );
  }
  return channel;
};

/**
 * The Tauri configuration merged over `tauri.conf.json` and the bundle
 * overlay: the channel's name, identifier, window title and icons, the
 * signing identity, ad hoc (`-`) unless the caller names one, and the app's
 * version when the caller names one.
 * @param {Channel} channel
 * @param {{ app: { windows: ReadonlyArray<Record<string, unknown>> } }} base
 * @param {{ signingIdentity?: string; version?: string }} [build]
 * @returns {Overlay}
 */
export const channelOverlay = (
  channel,
  base,
  { signingIdentity = "-", version } = {},
) => ({
  app: {
    windows: base.app.windows.map((window) => ({
      ...window,
      title: channel.productName,
    })),
  },
  bundle: {
    icon: ICON_FILES.map((file) => `${channel.icons}/${file}`),
    macOS: { signingIdentity },
  },
  identifier: channel.identifier,
  productName: channel.productName,
  ...(version === undefined ? {} : { version }),
});

/** The disk image the release publishes, e.g. `maia-nightly-macos-arm64.dmg`. @param {Channel} channel */
export const diskImageName = (channel) =>
  `maia-${channel.channel}-macos-arm64.dmg`;

/** Where the build leaves the app and the disk image. @param {Channel} channel */
export const outputsOf = (channel) => {
  const bundle = join(tauriRoot, "target/release/bundle");
  return {
    app: join(bundle, "macos", `${channel.productName}.app`),
    diskImage: join(bundle, "dmg", diskImageName(channel)),
  };
};

/**
 * @param {string} command
 * @param {ReadonlyArray<string>} arguments_
 * @param {NodeJS.ProcessEnv} [environment]
 */
const run = (command, arguments_, environment = process.env) => {
  const result = spawnSync(command, arguments_, {
    cwd: desktopRoot,
    env: environment,
    stdio: "inherit",
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(
      `${command} ${arguments_.join(" ")} exited ${String(result.status)}.`,
    );
  }
};

/**
 * A disk image that holds the app and a link to /Applications, made with
 * the system's own `hdiutil`, which needs no window server.
 * @param {Channel} channel
 * @param {{ app: string; diskImage: string }} outputs
 */
const makeDiskImage = (channel, outputs) => {
  const staging = join(tauriRoot, "target/channel", `${channel.channel}-dmg`);
  rmSync(staging, { force: true, recursive: true });
  mkdirSync(staging, { recursive: true });
  run("ditto", [outputs.app, join(staging, `${channel.productName}.app`)]);
  symlinkSync("/Applications", join(staging, "Applications"));
  rmSync(dirname(outputs.diskImage), { force: true, recursive: true });
  mkdirSync(dirname(outputs.diskImage), { recursive: true });
  run("hdiutil", [
    "create",
    "-quiet",
    "-volname",
    channel.productName,
    "-srcfolder",
    staging,
    "-fs",
    "HFS+",
    "-format",
    "UDZO",
    outputs.diskImage,
  ]);
  rmSync(staging, { force: true, recursive: true });
};

/**
 * The commit a build records: the one `MAIA_DESKTOP_BUILD_COMMIT` names,
 * else the release's `MAIA_SOURCE_REVISION`; none for a local build.
 * @param {NodeJS.ProcessEnv} environment
 * @returns {string | undefined}
 */
export const buildCommitOf = (environment) =>
  environment.MAIA_DESKTOP_BUILD_COMMIT?.trim() ||
  environment.MAIA_SOURCE_REVISION?.trim() ||
  undefined;

/** The release the Node bundle holds, as its manifest names it. */
const bundledVersion = () => {
  const manifest = /** @type {{ version?: unknown }} */ (
    JSON.parse(
      readFileSync(join(BUNDLE_DIRECTORY, BUNDLE_FILES.manifest), "utf8"),
    )
  );
  if (typeof manifest.version !== "string") {
    throw new TypeError("The Node bundle's manifest names no version.");
  }
  return manifest.version;
};

/** Writes the channel's Tauri overlay, for an app of `version` when named, and returns its path. @param {Channel} channel @param {string} [version] */
export const writeOverlay = (channel, version) => {
  const base =
    /** @type {{ app: { windows: ReadonlyArray<Record<string, unknown>> } }} */ (
      JSON.parse(readFileSync(join(tauriRoot, "tauri.conf.json"), "utf8"))
    );
  const overlay = join(
    tauriRoot,
    "target/channel",
    `${channel.channel}.conf.json`,
  );
  mkdirSync(dirname(overlay), { recursive: true });
  writeFileSync(
    overlay,
    `${JSON.stringify(
      channelOverlay(channel, base, {
        signingIdentity: process.env.APPLE_SIGNING_IDENTITY?.trim() || "-",
        ...(version === undefined ? {} : { version }),
      }),
      undefined,
      2,
    )}\n`,
  );
  return overlay;
};

/**
 * Builds the app with the overlay at `overlay`, recording the commit the
 * environment names (`buildCommitOf`).
 * @param {string} overlay
 */
const buildApp = (overlay) => {
  const commit = buildCommitOf(process.env);
  run(
    "pnpm",
    [
      "exec",
      "tauri",
      "build",
      "--bundles",
      "app",
      "--config",
      "src-tauri/tauri.bundle.conf.json",
      "--config",
      overlay,
    ],
    commit === undefined
      ? process.env
      : { ...process.env, ["MAIA_DESKTOP_BUILD_COMMIT"]: commit },
  );
};

/** @param {string} name */
const build = (name) => {
  if (process.platform !== "darwin" || process.arch !== "arm64") {
    throw new Error(
      "The channel build makes an Apple silicon app; run it on an Apple silicon Mac.",
    );
  }
  const channel = channelNamed(name);
  run(process.execPath, [join(desktopRoot, "scripts/node-bundle.mjs")]);
  buildApp(writeOverlay(channel, bundledVersion()));
  const outputs = outputsOf(channel);
  if (!existsSync(outputs.app))
    throw new Error(`Tauri left no ${outputs.app}.`);
  run("codesign", ["--verify", "--deep", "--strict", outputs.app]);
  makeDiskImage(channel, outputs);
  console.log(JSON.stringify({ channel: channel.channel, ...outputs }));
};

if (fileURLToPath(import.meta.url) === resolve(process.argv[1] ?? "")) {
  try {
    build(process.argv[2] ?? "");
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
