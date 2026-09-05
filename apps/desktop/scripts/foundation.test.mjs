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
    "The local Maia renderer may use only the bounded credential-bearing local-node transport and short-lived realtime voice token minting.",
  );
  assert.deepEqual(stringArray(capability.windows), ["main"]);
  assert.deepEqual(stringArray(capability.platforms), ["linux", "macOS"]);
  assert.deepEqual(capability.permissions, [
    "allow-terminal-request",
    "allow-terminal-cancel",
    "allow-node-status",
    "allow-voice-realtime-token",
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

const desktopRustSources = () =>
  [
    "build.rs",
    "src/lib.rs",
    "src/main.rs",
    "src/renderer_origin.rs",
    "src/terminal_bridge.rs",
    "src/voice_bridge.rs",
  ]
    .map((path) => readFileSync(resolve(tauriRoot, path), "utf8"))
    .join("\n");

/** @param {string} relative */
const readRepositorySource = (relative) =>
  readFileSync(resolve(repositoryRoot, relative), "utf8");

const readPlatformAdapters = () => ({
  nodeStatus: readRepositorySource(
    "packages/platform-services/src/desktop-node-status.ts",
  ),
  terminal: readRepositorySource(
    "packages/platform-services/src/desktop-terminal.ts",
  ),
  voice: readRepositorySource(
    "packages/platform-services/src/desktop-voice.ts",
  ),
});

/** @param {string} rustSources */
const assertReviewedRendererLocalNodeMethods = (rustSources) => {
  const reviewedMethods =
    /const REVIEWED_RENDERER_LOCAL_NODE_METHODS:[\s\S]*?\];/u.exec(
      rustSources,
    )?.[0] ?? "";
  assert.deepEqual(
    [...reviewedMethods.matchAll(/"([a-z.]+)"/gu)].map((match) => match[1]),
    [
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
      "workspace.context.show",
      "workspace.select",
    ],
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
  assert.doesNotMatch(rustSources, /\.plugin\(|sidecar|Command::new/u);
  assert.deepEqual(
    [...buildSource.matchAll(/"((?:node|terminal|voice)_[a-z_]+)"/gu)].map(
      (match) => match[1],
    ),
    [
      "terminal_request",
      "terminal_cancel",
      "node_status",
      "voice_realtime_token",
    ],
  );
  assert.deepEqual(
    [
      ...rustSources.matchAll(
        /#\[tauri::command\]\s+pub (?:async )?fn (\w+)/gu,
      ),
    ].map((match) => match[1]),
    [
      "terminal_request",
      "terminal_cancel",
      "node_status",
      "voice_realtime_token",
    ],
  );
  assertReviewedRendererLocalNodeMethods(rustSources);
});

void test("keeps Tauri imports at the platform edge of the shared Expo renderer", () => {
  const clientDependencies = dependenciesFor("apps/client/package.json");
  const platformDependencies = dependenciesFor(
    "packages/platform-services/package.json",
  );
  assert.deepEqual(tauriDependencies(clientDependencies), []);
  assert.deepEqual(tauriDependencies(platformDependencies), [
    ["@tauri-apps/api", "2.11.1"],
  ]);
  const adapters = readPlatformAdapters();
  assertTauriAdapters([adapters.nodeStatus, adapters.terminal, adapters.voice]);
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
