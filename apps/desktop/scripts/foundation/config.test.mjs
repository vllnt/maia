import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";

import {
  desktopRoot,
  objectValue,
  readJsonObject,
  readTauriSource,
  repositoryRoot,
  stringArray,
  stringValue,
  tauriRoot,
} from "./testing/fixture.mjs";

/** The main window's permissions, one per command it may call. */
const MAIN_PERMISSIONS = [
  "allow-node-request",
  "allow-node-cancel",
  "allow-node-status",
  "allow-node-lifecycle-status",
  "allow-node-lifecycle-start",
  "allow-shell-capabilities",
  "allow-observation-subscribe",
  "allow-observation-cancel",
  "allow-session-attach",
  "allow-session-detach",
  "allow-voice-realtime-token",
  "allow-microphone-permission",
  "allow-dictation-start",
  "allow-dictation-finish",
  "allow-dictation-cancel",
  "allow-folder-pick",
  "allow-shell-update-status",
  "allow-page-busy-set",
  "allow-shell-update-apply",
  "allow-shell-menu-bind",
  "allow-shell-badge-set",
  "allow-shell-ready",
];

/** @param {Record<string, unknown>} capability */
const assertMainCapability = (capability) => {
  assert.equal(
    capability.description,
    "The local Maia renderer may use only the bounded credential-bearing local-node transport, a read of which shell capabilities the installed Node reports, the native Node observation and Session attach relays, short-lived realtime voice token minting, OS microphone permission, on-device dictation into the composer, the native folder chooser for a new Project, the shell's update status, the page's busy report and an update apply the page asks for, the native menu bar's commands from the page's command table, the app icon badge's count, and the one-time ready signal a self-update follower waits for.",
  );
  assert.deepEqual(stringArray(capability.windows), ["main"]);
  assert.deepEqual(stringArray(capability.platforms), ["linux", "macOS"]);
  assert.deepEqual(capability.permissions, MAIN_PERMISSIONS);
  assert.equal(Object.hasOwn(capability, "remote"), false);
};

void test("every channel's icon is black and white alone", () => {
  const { channels } = readJsonObject(resolve(tauriRoot, "channels.json"));
  assert.ok(Array.isArray(channels));
  const sources = channels.map((channel) =>
    readTauriSource(`${String(objectValue(channel).icons)}/foundation.svg`),
  );
  assert.equal(sources.length, 3);
  sources.forEach((source) => {
    const colours = [
      ...source.matchAll(
        /(?:fill|stroke|stop-color|color)\s*[=:]\s*"?([^";\s/>]+)|(#[0-9a-f]+)/giu,
      ),
    ].map((match) => (match[1] ?? match[2] ?? "").toLowerCase());
    assert.ok(colours.length > 0);
    assert.deepEqual(
      colours.filter(
        (colour) =>
          !["#000", "#000000", "#fff", "#ffffff", "none"].includes(colour),
      ),
      [],
    );
  });
});

void test("binds Tauri to the local web export with scoped native bridges", () => {
  const desktopManifest = readJsonObject(resolve(desktopRoot, "package.json"));
  const scripts = objectValue(desktopManifest.scripts);
  const configuration = readJsonObject(resolve(tauriRoot, "tauri.conf.json"));
  const build = objectValue(configuration.build);
  const app = objectValue(configuration.app);
  const security = objectValue(app.security);
  const capability = readJsonObject(
    resolve(tauriRoot, "capabilities", "main-window.json"),
  );
  const frontend = resolve(tauriRoot, stringValue(build.frontendDist));

  assert.equal(configuration.identifier, "dev.maia.desktop");
  assert.equal(frontend, resolve(repositoryRoot, "apps/web/out"));
  assert.equal(
    scripts["build:renderer"],
    "pnpm exec turbo run build:export --filter=@maiaos/web",
  );
  assert.equal(build.beforeBuildCommand, "pnpm build:renderer");
  assert.equal(build.removeUnusedCommands, true);
  assert.equal(app.withGlobalTauri, false);
  assert.deepEqual(stringArray(security.capabilities), ["main-window"]);
  assert.equal(security.freezePrototype, false);
  assert.deepEqual(stringArray(security.dangerousDisableAssetCspModification), [
    "style-src",
  ]);
  assertMainCapability(capability);
});

void test("declares microphone and speech purposes for Tauri macOS development and future bundles", () => {
  // Tauri reads this conventional path for both dev embedding and bundle merging.
  const plist = readFileSync(resolve(tauriRoot, "Info.plist"), "utf8");
  assert.deepEqual(
    [...plist.matchAll(/<key>([^<]+)<\/key>/gu)].map((match) => match[1]),
    ["NSMicrophoneUsageDescription", "NSSpeechRecognitionUsageDescription"],
  );
  assert.match(
    plist,
    /<string>Maia uses your microphone for dictation and voice conversations when you start the microphone\.<\/string>/u,
  );
  const cargo = readFileSync(resolve(tauriRoot, "Cargo.toml"), "utf8");
  assert.match(
    cargo,
    /\[features\][\s\S]*?custom-protocol = \["tauri\/custom-protocol"\]/u,
  );
  assert.doesNotMatch(
    cargo.split("[dependencies]")[1] ?? "",
    /"custom-protocol"/u,
  );
  assert.match(
    readFileSync(resolve(tauriRoot, "build.rs"), "utf8"),
    /cargo:rerun-if-changed=Info\.plist/u,
  );
  assert.match(
    readFileSync(resolve(tauriRoot, "Entitlements.plist"), "utf8"),
    /com\.apple\.security\.device\.audio-input/u,
  );
});

void test("exports the real web renderer before every native check", () => {
  const desktopManifest = readJsonObject(resolve(desktopRoot, "package.json"));
  const scripts = objectValue(desktopManifest.scripts);
  const nativeCheck = stringValue(scripts["check:native"]);
  const rendererBuild = "pnpm build:renderer";
  const rendererBuildIndex = nativeCheck.indexOf(rendererBuild);

  assert.ok(rendererBuildIndex >= 0);
  ["cargo fmt", "cargo clippy", "cargo test"].forEach((cargoCommand) => {
    const cargoCommandIndex = nativeCheck.indexOf(cargoCommand);
    assert.ok(cargoCommandIndex > rendererBuildIndex);
  });
});

void test("keeps production content local and denies executable web content", () => {
  const configuration = readJsonObject(resolve(tauriRoot, "tauri.conf.json"));
  const app = objectValue(configuration.app);
  const security = objectValue(app.security);
  const csp = objectValue(security.csp);
  assert.equal(csp["default-src"], "'self'");
  assert.equal(csp["script-src"], "'self'");
  assert.equal(csp["object-src"], "'none'");
  assert.equal(csp["frame-src"], "'none'");
  assert.equal(
    csp["connect-src"],
    "'self' data: ipc: http://ipc.localhost wss://ai-gateway.vercel.sh",
  );
  assert.doesNotMatch(JSON.stringify(csp), /https:|ws:\/\/|unsafe-eval/u);
  assert.equal(objectValue(configuration.bundle).active, false);
});

void test("bundles only an unsigned local app through an explicit overlay", () => {
  const desktopManifest = readJsonObject(resolve(desktopRoot, "package.json"));
  assert.equal(
    objectValue(desktopManifest.scripts)["build:app"],
    "node scripts/node-bundle.mjs && tauri build --bundles app --config src-tauri/tauri.bundle.conf.json",
  );
  const bundle = objectValue(
    readJsonObject(resolve(tauriRoot, "tauri.bundle.conf.json")).bundle,
  );
  assert.equal(bundle.active, true);
  assert.deepEqual(stringArray(bundle.targets), ["app"]);
  assert.equal(bundle.createUpdaterArtifacts, false);
  assert.equal(
    JSON.stringify(objectValue(bundle.macOS).signingIdentity),
    "null",
  );
  const base = objectValue(
    readJsonObject(resolve(tauriRoot, "tauri.conf.json")).bundle,
  );
  assert.equal(objectValue(base.macOS).minimumSystemVersion, "11.0");
  assert.doesNotMatch(
    JSON.stringify(bundle),
    /updater|pubkey|signingIdentity":"/u,
  );
});

void test("the Help menu opens one fixed docs address through a native helper", () => {
  const helper = readTauriSource("native/macos_docs.m");
  assert.deepEqual(
    [...helper.matchAll(/@"([^"]*)"/gu)].map((match) => match[1]),
    ["https://maia-os.vllnt.com/en/docs"],
  );
  assert.match(
    readTauriSource("native/macos_docs.h"),
    /void maia_macos_open_docs\(void\);/u,
  );
});

void test("dictation recognizes on device, keeps no audio and compiles no file input into the app", () => {
  const shim = readTauriSource("native/macos_dictation.m");
  assert.match(
    readTauriSource("Info.plist"),
    /<string>Maia turns your speech into text in the message field, on this Mac\. Audio is not stored or sent\.<\/string>/u,
  );
  assert.match(shim, /request\.requiresOnDeviceRecognition = YES;/u);
  assert.match(shim, /!recognizer\.supportsOnDeviceRecognition/u);
  assert.doesNotMatch(
    shim,
    /initForWriting|writeFromBuffer|NSFileManager|writeToFile/u,
  );
  // Audio file input belongs to the ignored live fixture build: outside
  // every MAIA_DICTATION_FIXTURE branch the app reads no audio file.
  const production = shim.replaceAll(
    /#ifdef MAIA_DICTATION_FIXTURE[\s\S]*?#(?:else|endif)/gu,
    "",
  );
  assert.notEqual(production, shim);
  assert.doesNotMatch(production, /AVAudioFile|maia_dictation_start_file/u);
  assert.doesNotMatch(
    readTauriSource("build.rs"),
    /MAIA_DICTATION_FIXTURE|macos_dictation_fixture/u,
  );
});

void test("the ignored live dictation test compiles two native files that exist, and the fixture finds the shim's header", () => {
  // A Mac host runs the live test, so a moved file would fail there first.
  const named = [
    ...readTauriSource("src/voice/dictation_live_fixture.rs").matchAll(
      /native\.join\("([^"]+)"\)/gu,
    ),
  ].map((match) => match[1]);
  assert.deepEqual(named, [
    "macos_dictation.m",
    "testing/macos_dictation_fixture.m",
  ]);
  // Reading a file that does not exist throws.
  named.forEach((file) => {
    assert.notEqual(readTauriSource(`native/${file}`), "");
  });
  const fixture = readTauriSource("native/testing/macos_dictation_fixture.m");
  const include = /#include "([^"]+)"/u.exec(fixture)?.[1] ?? "";
  assert.equal(include, "../macos_dictation.h");
  assert.notEqual(readTauriSource(`native/testing/${include}`), "");
});
