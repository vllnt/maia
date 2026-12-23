import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { parseDesktopReviewedMethods } from "../../../scripts/quality/registry-parity.mjs";

const desktopRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repositoryRoot = resolve(desktopRoot, "../..");
const tauriRoot = resolve(desktopRoot, "src-tauri");

/**
 * @param {unknown} value
 * @returns {Record<string, unknown>}
 */
const objectValue = (value) => {
  assert.ok(value !== null && typeof value === "object");
  assert.equal(Array.isArray(value), false);
  return /** @type {Record<string, unknown>} */ (value);
};

/** @param {unknown} value */
const stringValue = (value) => {
  assert.equal(typeof value, "string");
  return /** @type {string} */ (value);
};

/** @param {unknown} value */
const stringArray = (value) => {
  assert.ok(Array.isArray(value));
  assert.ok(value.every((item) => typeof item === "string"));
  return /** @type {Array<string>} */ (value);
};

/** @param {string} path */
const readJsonObject = (path) => {
  const value = /** @type {unknown} */ (JSON.parse(readFileSync(path, "utf8")));
  return objectValue(value);
};

/** @param {string} relative */
const dependenciesFor = (relative) => {
  const manifest = readJsonObject(resolve(repositoryRoot, relative));
  return {
    ...objectValue(manifest.dependencies),
    ...objectValue(manifest.devDependencies),
  };
};

/** @param {Record<string, unknown>} dependencies */
const tauriDependencies = (dependencies) =>
  Object.entries(dependencies).filter(([name]) =>
    name.startsWith("@tauri-apps/"),
  );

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

const DESKTOP_COMMANDS = [
  "node_request",
  "node_cancel",
  "node_status",
  "node_lifecycle_status",
  "node_lifecycle_start",
  "shell_capabilities",
  "observation_subscribe",
  "observation_cancel",
  "session_attach",
  "session_detach",
  "voice_realtime_token",
  "microphone_permission",
  "dictation_start",
  "dictation_finish",
  "dictation_cancel",
  "folder_pick",
  "shell_update_status",
  "page_busy_set",
  "shell_update_apply",
  "shell_menu_bind",
  "shell_badge_set",
  "shell_ready",
];

const desktopRustSources = () =>
  [
    "build.rs",
    "src/lib.rs",
    "src/main.rs",
    "src/shell/renderer_origin.rs",
    "src/node/node_bridge.rs",
    "src/dialogs/native_confirmation.rs",
    "src/node/node_lifecycle.rs",
    "src/node/node_setup.rs",
    "src/observation/observation_bridge.rs",
    "src/observation/session_attach.rs",
    "src/voice/voice_bridge.rs",
    "src/voice/os_microphone.rs",
    "src/voice/dictation_bridge.rs",
    "src/dialogs/folder_picker.rs",
    "src/shell/shell_update.rs",
    "src/shell/shell_menu.rs",
    "src/shell/app_badge.rs",
    "src/shell/desktop_ready.rs",
  ]
    .map((path) => readFileSync(resolve(tauriRoot, path), "utf8"))
    .join("\n");

/** @param {string} relative */
const readTauriSource = (relative) =>
  readFileSync(resolve(tauriRoot, relative), "utf8");

/** @param {string} relative */
const readRepositorySource = (relative) =>
  readFileSync(resolve(repositoryRoot, relative), "utf8");

/** The reviewed allowlist; `registry-parity.mjs` checks it against descriptors. */
const readDesktopNodeMethods = () =>
  readFileSync(resolve(tauriRoot, "src/node/node_methods.rs"), "utf8");

/** The requests the native sheet gates: consequential or destructive, minus the two exemptions. */
const sheetGatedMethods = () => {
  const source = readDesktopNodeMethods();
  const declared = Number(
    /const DESKTOP_NODE_METHODS: \[\(&str, DesktopRisk\); (\d+)\]/u.exec(
      source,
    )?.[1],
  );
  const rows = parseDesktopReviewedMethods(source);
  // A row the parser cannot read fails here instead of vanishing.
  assert.equal(rows.length, declared);
  const exemptList =
    /NATIVE_CONFIRMATION_EXEMPT_METHODS: \[&str; \d+\] = \[([^\]]*)\]/u.exec(
      source,
    )?.[1] ?? "";
  const exempt = new Set(
    [...exemptList.matchAll(/"([^"]+)"/gu)].map((match) => match[1]),
  );
  assert.equal(exempt.size, 2);
  return rows
    .filter(
      ({ method, risk }) =>
        (risk === "consequential" || risk === "destructive") &&
        !exempt.has(method),
    )
    .map(({ method }) => method)
    .toSorted();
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

void test("the README names every request the native sheet gates", () => {
  const readme = readFileSync(resolve(desktopRoot, "README.md"), "utf8");
  const bullet = readme.slice(
    readme.indexOf("- **Native confirmation.**"),
    readme.indexOf("opens a native macOS sheet"),
  );
  assert.deepEqual(
    [...bullet.matchAll(/`([a-z-]+(?:\.[a-z-]+)+)`/gu)]
      .map((match) => match[1])
      .toSorted(),
    sheetGatedMethods(),
  );
});

void test("managed result read reuses registered read-only SDK operation and bounded Node output", () => {
  const methods = readRepositorySource(
    "packages/protocol/src/local-node/node-api/methods.ts",
  );
  const descriptor = readRepositorySource(
    "packages/protocol/src/session/feature.ts",
  );
  const schema = readRepositorySource(
    "packages/protocol/src/turn/effect-schema.ts",
  );
  const sdk = readRepositorySource(
    "packages/sdk/src/client/local-node-client.ts",
  );
  assert.match(methods, /"turn.show"/u);
  // A read that records no receipt of its own, so receipt.list never filters on it.
  assert.match(
    descriptor,
    /method: "turn\.show",\s+nodeHandler: "turn",\s+policy: \{[^}]*ownReceipt: false,[^}]*risk: "read",\s+\}/u,
  );
  assert.match(schema, /method: Schema.Literal\("turn.show"\)/u);
  assert.match(schema, /responseText: turnResponseTextEffectSchema/u);
  assert.match(sdk, /showTurn:/u);
  assert.match(
    readDesktopNodeMethods(),
    /\("turn\.show", DesktopRisk::Read\)/u,
  );
});

/** @param {string} rustSources */
const assertReviewedRendererLocalNodeMethods = (rustSources) => {
  assert.match(rustSources, /\.and_then\(desktop_method_risk\)/u);
  assert.match(
    readDesktopNodeMethods(),
    /const DESKTOP_NODE_METHODS: \[\(&str, DesktopRisk\); \d+\] = \[/u,
  );
};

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

/**
 * Rust sources minus the build script and the two reviewed process spawners.
 * @param {string} rustSources
 * @param {string} buildSource
 * @returns {string}
 */
const withoutSpawners = (rustSources, buildSource) =>
  rustSources
    .replace(buildSource, "")
    .replace(readTauriSource("src/node/node_lifecycle.rs"), "")
    .replace(readTauriSource("src/node/node_remote.rs"), "");

void test("registers only bounded transports and no plugin or bundled sidecar", () => {
  const rustSources = desktopRustSources();
  const buildSource = readFileSync(resolve(tauriRoot, "build.rs"), "utf8");
  assert.doesNotMatch(rustSources, /\.plugin\(|externalBin|sidecar\(/u);
  assert.doesNotMatch(
    withoutSpawners(rustSources, buildSource),
    /Command::new/u,
  );
  assert.match(buildSource, /clang/u);
  assert.deepEqual(
    [
      ...buildSource.matchAll(
        /"((?:node|shell|page|observation|session|terminal|voice|microphone|dictation|folder|desktop)_[a-z_]+)"/gu,
      ),
    ].map((match) => match[1]),
    DESKTOP_COMMANDS,
  );
  assert.deepEqual(
    [
      ...rustSources.matchAll(
        /#\[tauri::command\]\s+pub (?:async )?fn (\w+)/gu,
      ),
    ].map((match) => match[1]),
    DESKTOP_COMMANDS,
  );
  assertReviewedRendererLocalNodeMethods(rustSources);
});

void test("reaches a remote Node only through the system ssh with the SDK's options", () => {
  const remote = readTauriSource("src/node/node_remote.rs");
  assert.deepEqual(
    [...remote.matchAll(/Command::new\(([^)]*)\)/gu)].map((match) => match[1]),
    ["&self.ssh_program"],
  );
  assert.match(remote, /const SSH_PROGRAM: &str = "\/usr\/bin\/ssh";/u);
  assert.deepEqual(
    [
      "BatchMode=yes",
      "ForwardAgent=no",
      "ClearAllForwardings=yes",
      "ControlMaster=no",
      "SendEnv=-*",
    ].filter((option) => !remote.includes(`"${option}"`)),
    [],
  );
  assert.match(
    remote,
    /"-T"\.to_owned\(\),\s*"--"\.to_owned\(\),\s*self\.host\.clone\(\)/u,
  );
});

void test("a new page or a closed window releases what the page before it held", () => {
  const entry = readTauriSource("src/lib.rs");
  assert.match(
    entry,
    /\.on_page_load\(\|webview, payload\| \{\s*if payload\.event\(\) == tauri::webview::PageLoadEvent::Started \{\s*renderer_gone\(webview\);\s*\}\s*\}\)/u,
  );
  assert.match(
    entry,
    /\.on_window_event\(\|window, event\| \{\s*if let tauri::WindowEvent::Destroyed = event \{\s*renderer_gone\(window\);\s*\}\s*\}\)/u,
  );
  const release = entry.slice(entry.indexOf("fn renderer_gone<"));
  const calls = [
    /voice::dictation_bridge::renderer_gone\(\);/u,
    /\.state::<observation::observation_bridge::ObservationRegistry>\(\)\s*\.cancel_all\(\);/u,
    /\.state::<observation::session_attach::AttachRegistry>\(\)\s*\.cancel_all\(\);/u,
  ];
  assert.deepEqual(
    calls.filter((call) => !call.test(release)),
    [],
  );
  assert.equal(entry.match(/renderer_gone\((?:webview|window)\)/gu)?.length, 2);
});

void test("starts only the configured or installed maia-node, and sets up only through the Node's own commands", () => {
  const lifecycle = readTauriSource("src/node/node_lifecycle.rs");
  // Exclude subprocess fixtures behind Rust's test configuration.
  const testBoundary = lifecycle.indexOf(
    "#[cfg(all(test, unix))]\nmod tests {",
  );
  assert.notEqual(testBoundary, -1);
  const production = lifecycle.slice(0, testBoundary);
  assert.deepEqual(
    [...production.matchAll(/Command::new\(([^)]*)\)/gu)].map(
      (match) => match[1],
    ),
    ["executable", "executable"],
  );
  assert.match(lifecycle, /\.args\(\["--desktop", "--profile", profile\]\)/u);
  // The capability check reads the service state and changes nothing (D-395).
  assert.match(
    production,
    /\["service", "show", "--profile", profile, "--json"\]\.map\(OsString::from\)/u,
  );
  assert.doesNotMatch(production, /"start"|"uninstall"/u);
  assert.doesNotMatch(lifecycle, /launchctl|LaunchAgent|systemctl/u);
});

/** The lines of `src/node/node_setup.rs` before its tests. */
const setupProduction = () => {
  const setup = readTauriSource("src/node/node_setup.rs");
  return setup.slice(0, setup.indexOf("#[cfg(test)]\nmod tests {"));
};

void test("sets up the bundled Node through the Node's own commands, with --yes (owner, 3 Dec)", () => {
  const lifecycle = readTauriSource("src/node/node_lifecycle.rs");
  const steps = [
    ...lifecycle.matchAll(/service_step\([^,]+, "([a-z]+)"/gu),
  ].map((match) => match[1]);
  assert.deepEqual([...new Set(steps)], ["install", "remove"]);
  const setup = setupProduction();
  assert.doesNotMatch(setup, /Command::new|std::fs::(?:write|rename|remove)/u);
  assert.match(setup, /"release", "install", &bundle\.version, "--from"/u);
  assert.match(
    setup,
    /"release",\s*"use",\s*&bundle\.version,\s*"--profile",\s*profile,\s*"--yes"/u,
  );
  assert.match(
    setup,
    /"service", step, "--profile", profile, "--yes", "--json"/u,
  );
  assert.doesNotMatch(setup, /launchctl|LaunchAgent|systemctl/u);
});

void test("only tests and development builds read the descriptor-path override", () => {
  const bridge = readTauriSource("src/node/node_bridge.rs");
  const production = bridge.slice(
    0,
    bridge.indexOf("#[cfg(test)]\nmod tests {"),
  );
  assert.equal(
    [...production.matchAll(/MAIA_DESKTOP_NODE_DESCRIPTOR_PATH"\)/gu)].length,
    1,
  );
  assert.match(
    production,
    /#\[cfg\(any\(test, feature = "dev-node-executable"\)\)\]\s*fn descriptor_path_override\(\) -> Option<PathBuf> \{\s*env::var_os\("MAIA_DESKTOP_NODE_DESCRIPTOR_PATH"\)/u,
  );
  assert.match(
    production,
    /#\[cfg\(not\(any\(test, feature = "dev-node-executable"\)\)\)\]\s*fn descriptor_path_override\(\) -> Option<PathBuf> \{\s*None\s*\}/u,
  );
});

void test("only development builds read the Node-executable override", () => {
  const lifecycle = readTauriSource("src/node/node_lifecycle.rs");
  const production = lifecycle.slice(
    0,
    lifecycle.indexOf("#[cfg(all(test, unix))]\nmod tests {"),
  );
  assert.equal(
    [...production.matchAll(/MAIA_DESKTOP_NODE_EXECUTABLE"\)/gu)].length,
    1,
  );
  assert.match(
    production,
    /#\[cfg\(feature = "dev-node-executable"\)\]\s*fn development_executable\(\) -> Option<PathBuf> \{\s*std::env::var_os\("MAIA_DESKTOP_NODE_EXECUTABLE"\)/u,
  );
  assert.match(
    production,
    /#\[cfg\(not\(feature = "dev-node-executable"\)\)\]\s*fn development_executable\(\) -> Option<PathBuf> \{\s*None\s*\}/u,
  );
  const cargo = readFileSync(resolve(tauriRoot, "Cargo.toml"), "utf8");
  assert.match(cargo, /^dev-node-executable = \[\]$/mu);
  assert.doesNotMatch(cargo, /^default = /mu);
  const scripts = objectValue(
    readJsonObject(resolve(desktopRoot, "package.json")).scripts,
  );
  Object.entries(scripts)
    .filter(([name]) => name !== "dev")
    .forEach(([, command]) => {
      assert.doesNotMatch(stringValue(command), /dev-node-executable/u);
    });
});

void test("Desktop compiles the sync timing probe only into a dev-sync-probe build", () => {
  const shell = readTauriSource("src/shell/mod.rs");
  assert.match(
    shell,
    /#\[cfg\(all\(feature = "dev-sync-probe", target_os = "macos"\)\)\]\s*pub\(crate\) mod sync_probe;/u,
  );
  const cargo = readFileSync(resolve(tauriRoot, "Cargo.toml"), "utf8");
  assert.match(cargo, /^dev-sync-probe = \[\]$/mu);
  const scripts = objectValue(
    readJsonObject(resolve(desktopRoot, "package.json")).scripts,
  );
  Object.values(scripts).forEach((command) => {
    assert.doesNotMatch(stringValue(command), /dev-sync-probe/u);
  });
});

void test("only a dev-sync-probe build reads the ssh override", () => {
  const remote = readTauriSource("src/node/node_remote.rs");
  const production = remote.slice(
    0,
    remote.indexOf("#[cfg(test)]\nmod tests {"),
  );
  assert.equal(
    [...production.matchAll(/MAIA_DESKTOP_SYNC_SSH"\)/gu)].length,
    1,
  );
  assert.match(
    production,
    /#\[cfg\(all\(feature = "dev-sync-probe", target_os = "macos"\)\)\]\s*fn ssh_program\(\) -> PathBuf \{\s*std::env::var_os\("MAIA_DESKTOP_SYNC_SSH"\)/u,
  );
  assert.match(
    production,
    /#\[cfg\(not\(all\(feature = "dev-sync-probe", target_os = "macos"\)\)\)\]\s*fn ssh_program\(\) -> PathBuf \{\s*PathBuf::from\(SSH_PROGRAM\)\s*\}/u,
  );
});

void test("Desktop reads the voice credential from the login store only", () => {
  const voice = readTauriSource("src/voice/voice_bridge.rs");
  const production = voice.slice(0, voice.indexOf("#[cfg(test)]"));
  assert.deepEqual(
    [...production.matchAll(/env::var_os\("([A-Z_]+)"\)/gu)].map(
      (match) => match[1],
    ),
    ["MAIA_HOME", "HOME"],
  );
  assert.doesNotMatch(production, /API_KEY/u);
});

void test("routes every reviewed renderer operation through authenticated Node API HTTP", () => {
  const bridge = readRepositorySource(
    "apps/desktop/src-tauri/src/node/node_bridge.rs",
  );
  assert.match(bridge, /fn exchange_node_request/u);
  assert.match(bridge, /status_preflight_envelope/u);
  assert.match(bridge, /request\.begin_dispatch\(\)\?;/u);
  assert.match(bridge, /\.http1_only\(\)/u);
  assert.match(bridge, /\.no_proxy\(\)/u);
  assert.match(bridge, /\.redirect\(Policy::none\(\)\)/u);
  assert.doesNotMatch(
    bridge,
    /UnixConnectionDescriptor|UnixStream|maia\.local\.bearer/u,
  );
  assertReviewedRendererLocalNodeMethods(bridge);
});

void test("gates consequential requests behind the native sheet before dispatch", () => {
  const bridge = readFileSync(
    resolve(tauriRoot, "src/node/node_bridge.rs"),
    "utf8",
  );
  const gate = bridge.indexOf(
    "if requires_native_confirmation(method, risk) {",
  );
  const confirm = bridge.indexOf(
    "confirmations.confirm(surface, request_id, prompt).await?;",
  );
  const dispatch = bridge.indexOf(
    "dispatch_node_request(descriptor_path, envelope, admission, deadline)",
  );
  assert.ok(gate >= 0 && gate < confirm && confirm < dispatch);
  const sheet = readFileSync(
    resolve(tauriRoot, "native/macos_confirmation.m"),
    "utf8",
  );
  assert.match(sheet, /beginSheetModalForWindow/u);
  assert.match(sheet, /approve\.keyEquivalent = @"";/u);
  assert.match(sheet, /approve\.enabled = NO;/u);
  assert.match(sheet, /MAIA_APPROVE_DELAY_MILLISECONDS = 750;/u);
  assert.doesNotMatch(sheet, /NSEventModifierFlagCommand/u);
  assert.match(sheet, /cancel\.keyEquivalent = @"\\033";/u);
});

/** The TypeScript files below a repository directory. @param {string} directory */
const typeScriptSources = (directory) =>
  readdirSync(resolve(repositoryRoot, directory), {
    recursive: true,
    withFileTypes: true,
  })
    .filter((entry) => entry.isFile() && /\.tsx?$/u.test(entry.name))
    .map((entry) => join(entry.parentPath, entry.name));

/**
 * The shell commands the SDK declares for the page: the `command` unions of
 * every source file of its shell module and the host's ready command.
 */
const sdkShellCommands = () =>
  readdirSync(resolve(repositoryRoot, "packages/sdk/src/shell"), {
    recursive: true,
    withFileTypes: true,
  })
    .filter(
      (entry) =>
        entry.isFile() &&
        /(?<!\.test)\.ts$/u.test(entry.name) &&
        !/[\\/]testing(?:[\\/]|$)/u.test(entry.parentPath),
    )
    .map((entry) =>
      readRepositorySource(
        relative(repositoryRoot, join(entry.parentPath, entry.name)),
      ),
    )
    .flatMap((source) => [
      ...[...source.matchAll(/command:((?:\s*\|?\s*"[a-z_]+")+)/gu)].flatMap(
        (match) =>
          [...(match[1] ?? "").matchAll(/"([a-z_]+)"/gu)].map(
            (name) => name[1] ?? "",
          ),
      ),
      ...[...source.matchAll(/readyCommand: "([a-z_]+)"/gu)].map(
        (match) => match[1] ?? "",
      ),
    ])
    .toSorted();

void test("the web renderer touches the shell through one adapter", () => {
  assert.deepEqual(
    tauriDependencies(dependenciesFor("apps/web/package.json")),
    [["@tauri-apps/api", "2.13.0"]],
  );
  const importers = [
    ...typeScriptSources("apps/web/src"),
    ...typeScriptSources("apps/web/app"),
  ]
    .filter((path) => readFileSync(path, "utf8").includes("@tauri-apps/"))
    .map((path) => relative(repositoryRoot, path));
  assert.deepEqual(importers, ["apps/web/src/host/context/shell-bridge.ts"]);
});

void test("Desktop registers every shell command the SDK declares for the page", () => {
  const called = sdkShellCommands();
  assert.deepEqual(called, [
    "folder_pick",
    "node_cancel",
    "node_lifecycle_start",
    "node_lifecycle_status",
    "node_request",
    "observation_cancel",
    "observation_subscribe",
    "page_busy_set",
    "session_attach",
    "session_detach",
    "shell_badge_set",
    "shell_capabilities",
    "shell_menu_bind",
    "shell_node_select",
    "shell_nodes_list",
    "shell_pair",
    "shell_ready",
    "shell_unpair",
    "shell_update_apply",
    "shell_update_status",
  ]);
  // The pairing commands belong to a shell that reaches its Nodes by
  // pairing (the phone); Desktop holds its Node's credential and reports
  // no pairing.
  assert.deepEqual(
    called.filter((command) => !DESKTOP_COMMANDS.includes(command)),
    ["shell_node_select", "shell_nodes_list", "shell_pair", "shell_unpair"],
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
