import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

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

/** @param {Record<string, unknown>} capability */
const assertMainCapability = (capability) => {
  assert.equal(
    capability.description,
    "The local Maia renderer may use only the bounded credential-bearing local-node transport, the native Node observation relay, short-lived realtime voice token minting, and OS microphone permission.",
  );
  assert.deepEqual(stringArray(capability.windows), ["main"]);
  assert.deepEqual(stringArray(capability.platforms), ["linux", "macOS"]);
  assert.deepEqual(capability.permissions, [
    "allow-terminal-request",
    "allow-terminal-cancel",
    "allow-node-status",
    "allow-observation-subscribe",
    "allow-observation-cancel",
    "allow-voice-realtime-token",
    "allow-microphone-permission",
  ]);
  assert.equal(Object.hasOwn(capability, "remote"), false);
};

/** @param {readonly string[]} adapters */
const assertTauriAdapters = (adapters) => {
  adapters.forEach((adapter) => {
    assert.match(adapter, /from "@tauri-apps\/api\/core"/u);
    assert.match(adapter, /"__TAURI_INTERNALS__" in globalThis/u);
  });
};

const DESKTOP_COMMANDS = [
  "terminal_request",
  "terminal_cancel",
  "node_status",
  "observation_subscribe",
  "observation_cancel",
  "voice_realtime_token",
  "microphone_permission",
];

const desktopRustSources = () =>
  [
    "build.rs",
    "src/lib.rs",
    "src/main.rs",
    "src/renderer_origin.rs",
    "src/terminal_bridge.rs",
    "src/observation_bridge.rs",
    "src/voice_bridge.rs",
    "src/os_microphone.rs",
  ]
    .map((path) => readFileSync(resolve(tauriRoot, path), "utf8"))
    .join("\n");

/** @param {string} relative */
const readRepositorySource = (relative) =>
  readFileSync(resolve(repositoryRoot, relative), "utf8");

const readPlatformAdapters = () => ({
  nodeStatus: readRepositorySource(
    "apps/client/src/platform/desktop/desktop-node-status.ts",
  ),
  observation: readRepositorySource(
    "apps/client/src/platform/desktop/desktop-observation.ts",
  ),
  terminal: readRepositorySource(
    "apps/client/src/platform/desktop/desktop-terminal.ts",
  ),
  voice: readRepositorySource(
    "apps/client/src/platform/desktop/desktop-voice.ts",
  ),
});

const REVIEWED_RENDERER_LOCAL_NODE_METHODS = [
  "container.list",
  "container.show",
  "interaction.list",
  "interaction.show",
  "interaction.respond",
  "presentation.catalog.show",
  "presentation.workspace-directory.show",
  "presentation.project-list.show",
  "presentation.session-list.show",
  "receipt.get",
  "session.list",
  "session.show",
  "turn.show",
  "terminal.create",
  "terminal.list",
  "terminal.show",
  "terminal.events.list",
  "terminal.read",
  "terminal.controller.request",
  "terminal.controller.request.show",
  "terminal.controller.acquire",
  "terminal.controller.release",
  "terminal.input.write",
  "terminal.session.resize",
  "terminal.session.signal",
  "terminal.session.close",
  "voice.orchestrator.context.show",
  "voice.orchestrator.tool.call",
  "voice.pi.relay",
  "voice.pi.relay.preview",
  "voice.pi.relay.reconcile",
  "voice.managed-turn.preview",
  "voice.managed-turn.confirm",
  "workspace.context.show",
  "workspace.select",
];

void test("managed result read reuses registered read-only SDK operation and bounded Node output", () => {
  const methods = readRepositorySource(
    "packages/protocol/src/local-node/methods.ts",
  );
  const policy = readRepositorySource(
    "packages/protocol/src/command-receipt/policy.ts",
  );
  const schema = readRepositorySource(
    "packages/protocol/src/turn/effect-schema.ts",
  );
  const sdk = readRepositorySource(
    "packages/sdk/src/client/local-node-client.ts",
  );
  assert.match(methods, /"turn.show"/u);
  assert.match(policy, /"turn.show"/u);
  assert.match(schema, /method: Schema.Literal\("turn.show"\)/u);
  assert.match(schema, /responseText: turnResponseTextEffectSchema/u);
  assert.match(sdk, /showTurn:/u);
  assert.ok(REVIEWED_RENDERER_LOCAL_NODE_METHODS.includes("turn.show"));
});

void test("native presentation admission matches the protocol catalog", () => {
  const catalog = readRepositorySource(
    "packages/protocol/src/presentation/catalog.ts",
  );
  const native = readRepositorySource(
    "apps/desktop/src-tauri/src/presentation_request.rs",
  );
  const pairs = ["VERSION", "DIGEST"].map((name) => [
    new RegExp(String.raw`CATALOG_${name}: &str =\s*"([^"]+)"`, "u").exec(
      native,
    )?.[1],
    new RegExp(
      String.raw`PRESENTATION_CATALOG_${name}\s*=\s*"([^"]+)"`,
      "u",
    ).exec(catalog)?.[1],
  ]);
  assert.ok(pairs.every(([, protocolValue]) => protocolValue));
  assert.deepEqual(
    pairs.map(([nativeValue]) => nativeValue),
    pairs.map(([, protocolValue]) => protocolValue),
  );
});

/** @param {string} rustSources */
const assertReviewedRendererLocalNodeMethods = (rustSources) => {
  const reviewedMethods =
    /const REVIEWED_RENDERER_LOCAL_NODE_METHODS:[\s\S]*?\];/u.exec(
      rustSources,
    )?.[0] ?? "";
  assert.deepEqual(
    [...reviewedMethods.matchAll(/"([a-z.-]+)"/gu)].map((match) => match[1]),
    REVIEWED_RENDERER_LOCAL_NODE_METHODS,
  );
};

void test("binds Tauri to the local Expo export with scoped native bridges", () => {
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
  assert.equal(frontend, resolve(repositoryRoot, "apps/client/dist"));
  assert.equal(scripts["build:renderer"], "pnpm --filter @maiaos/client build");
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

void test("declares microphone purpose for Tauri macOS development and future bundles", () => {
  // Tauri reads this conventional path for both dev embedding and bundle merging.
  const plist = readFileSync(resolve(tauriRoot, "Info.plist"), "utf8");
  assert.deepEqual(
    [...plist.matchAll(/<key>([^<]+)<\/key>/gu)].map((match) => match[1]),
    ["NSMicrophoneUsageDescription"],
  );
  assert.match(
    plist,
    /<string>Maia uses your microphone for voice conversations when you start the microphone\.<\/string>/u,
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

void test("exports the real Expo renderer before every native check", () => {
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

void test("registers only bounded transports and no plugin or sidecar", () => {
  const rustSources = desktopRustSources();
  const buildSource = readFileSync(resolve(tauriRoot, "build.rs"), "utf8");
  assert.doesNotMatch(rustSources, /\.plugin\(|sidecar/u);
  assert.doesNotMatch(rustSources.replace(buildSource, ""), /Command::new/u);
  assert.match(buildSource, /clang/u);
  assert.deepEqual(
    [
      ...buildSource.matchAll(
        /"((?:node|observation|terminal|voice|microphone)_[a-z_]+)"/gu,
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

void test("routes every reviewed renderer operation through authenticated Node API HTTP", () => {
  const bridge = readRepositorySource(
    "apps/desktop/src-tauri/src/terminal_bridge.rs",
  );
  assert.match(bridge, /fn exchange_terminal_request/u);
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

void test("keeps Tauri imports at the platform edge of the shared Expo renderer", () => {
  const clientDependencies = dependenciesFor("apps/client/package.json");
  assert.equal(clientDependencies["@maiaos/platform-services"], undefined);
  assert.deepEqual(tauriDependencies(clientDependencies), [
    ["@tauri-apps/api", "2.11.1"],
  ]);
  const adapters = readPlatformAdapters();
  assertTauriAdapters([
    adapters.nodeStatus,
    adapters.observation,
    adapters.terminal,
    adapters.voice,
  ]);
  assert.match(adapters.observation, /: unavailableNodeChangesLayer/u);
  assert.match(adapters.nodeStatus, /service: unavailableNodeStatusClient/u);
  assert.match(adapters.terminal, /service: unavailableTerminalClient/u);
  assert.doesNotMatch(
    readRepositorySource(
      "apps/client/src/features/terminal/terminal-client-port.ts",
    ),
    /@tauri-apps|node:|from "(?:fs|net|path)"/u,
  );
  assert.match(
    readRepositorySource("apps/client/app.config.ts"),
    /output:\s*"single"/u,
  );
});
