import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const scriptsDirectory = path.dirname(fileURLToPath(import.meta.url));
const clientDirectory = path.dirname(scriptsDirectory);
const repositoryDirectory = path.resolve(clientDirectory, "../..");
const sourceDirectory = path.join(clientDirectory, "src");
const configPath = path.join(sourceDirectory, "ui/theme/tamagui.config.ts");
const tokensPath = path.join(sourceDirectory, "ui/theme/tokens.ts");

/**
 * @param {string} directory
 * @returns {Promise<string[]>}
 */
async function sourceFiles(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const nested = await Promise.all(
    entries.map(async (entry) => {
      const entryPath = path.join(directory, entry.name);
      if (entry.isDirectory()) return sourceFiles(entryPath);
      return /\.(?:ts|tsx)$/u.test(entry.name) ? [entryPath] : [];
    }),
  );
  return nested.flat();
}

/**
 * @param {unknown} value
 * @returns {Record<string, unknown>}
 */
function requireRecord(value) {
  assert.ok(
    typeof value === "object" && value !== null && !Array.isArray(value),
  );
  return /** @type {Record<string, unknown>} */ (value);
}

/**
 * @param {[string, string]} entry
 */
function assertSourceArchitecture([file, source]) {
  const relative = path.relative(clientDirectory, file);
  assert.doesNotMatch(
    source,
    /from\s+["'](?:tamagui|@tamagui\/(?!core(?:["']))[^"']+)["']/u,
    `${relative} imports an unadmitted Tamagui surface`,
  );
  if (file !== configPath && file !== tokensPath) {
    assert.doesNotMatch(
      source,
      /(?:#[0-9a-f]{3,8}\b|\b(?:rgb|hsl)a?\()/iu,
      `${relative} defines a raw design color outside the theme tokens`,
    );
  }
  if (
    /(?:(?:^|[/-])(?:machine|model|registry)|\/features\/terminal\/client\/[^/]+|\/features\/terminal\/session\/client-provider)\.(?:ts|tsx)$/u.test(
      file,
    )
  ) {
    assert.doesNotMatch(
      source,
      /from\s+["']@tamagui\/core["']/u,
      `${relative} couples lifecycle/domain code to presentation`,
    );
  }
}

/**
 * @param {Array<[string, string]>} sources
 * @param {string} primitive
 */
function reactNativeValueImportOwners(sources, primitive) {
  return sources.flatMap(([file, source]) => {
    const imports = [
      ...source.matchAll(/import\s+([^;]+?)\s+from "react-native";/gu),
    ];
    const ownsPrimitive = imports.some((statement) => {
      const valueImports = (statement[1] ?? "").replaceAll(
        /\btype\s+\w+(?:\s+as\s+\w+)?/gu,
        "",
      );
      return new RegExp(`\\b${primitive}\\b`, "u").test(valueImports);
    });
    return ownsPrimitive ? [path.relative(clientDirectory, file)] : [];
  });
}

/** @param {Array<[string, string]>} sources */
function assertReactNativeBoundaryOwners(sources) {
  assert.deepEqual(reactNativeValueImportOwners(sources, "Pressable"), [
    "src/ui/atoms/interactive-frame.tsx",
  ]);
  assert.deepEqual(reactNativeValueImportOwners(sources, "ScrollView"), [
    "src/ui/atoms/scroll-surface.tsx",
  ]);
  assert.deepEqual(reactNativeValueImportOwners(sources, "TextInput"), [
    "src/ui/atoms/fields/text-field.tsx",
  ]);
  assert.deepEqual(reactNativeValueImportOwners(sources, "Text"), []);
  assert.deepEqual(reactNativeValueImportOwners(sources, "View"), []);
}

/** @param {Array<[string, string]>} sources */
function assertSharedTokenOwner(sources) {
  assert.deepEqual(
    sources.flatMap(([file, source]) =>
      /["']@vllnt\/ui-core(?:\/[^"']*)?["']/u.test(source)
        ? [path.relative(clientDirectory, file)]
        : [],
    ),
    ["src/ui/theme/tokens.ts"],
  );
}

/** @param {Array<[string, string]>} sources */
function assertReactDomBoundaryOwners(sources) {
  assert.deepEqual(
    sources.flatMap(([file, source]) =>
      /from\s+["']react-dom["']/u.test(source)
        ? [path.relative(clientDirectory, file)]
        : [],
    ),
    [],
  );
}

async function readClientDependencies() {
  /** @type {unknown} */
  const parsedManifest = JSON.parse(
    await readFile(path.join(clientDirectory, "package.json"), "utf8"),
  );
  const manifest = requireRecord(parsedManifest);
  return {
    ...requireRecord(manifest.dependencies),
    ...requireRecord(manifest.devDependencies),
  };
}

async function readClientSources() {
  const files = await sourceFiles(sourceDirectory);
  /** @type {Array<[string, string]>} */
  const sources = await Promise.all(
    files.map(async (file) => [file, await readFile(file, "utf8")]),
  );
  return sources;
}

/** @param {string} relative */
async function readClientSource(relative) {
  return readFile(path.join(clientDirectory, relative), "utf8");
}

/** @param {string} source */
function assertRendererTeardown(source) {
  [
    "queue.dispose();",
    "stopObservingSize();",
    "title.dispose();",
    "input.dispose();",
    "terminal.dispose();",
    "releaseStyles();",
  ].forEach((statement) => {
    assert.ok(source.includes(statement));
  });
  assert.match(source, /cancelAnimationFrame\(frame\)/u);
  assert.match(source, /observer\.disconnect\(\)/u);
  assert.match(source, /return interrupt;/u);
}

const desktopProjections = new Set([
  path.join(sourceDirectory, "platform/cockpit.web.ts"),
  path.join(sourceDirectory, "platform/dictation.web.ts"),
  path.join(sourceDirectory, "platform/single-session-client.web.tsx"),
  path.join(sourceDirectory, "platform/terminal-client.web.tsx"),
  path.join(sourceDirectory, "platform/managed-session.web.ts"),
  path.join(sourceDirectory, "platform/node-lifecycle.web.ts"),
  path.join(sourceDirectory, "platform/interaction.web.ts"),
  path.join(sourceDirectory, "platform/voice-input.web.ts"),
]);
// Static `from` clauses and dynamic `import()` calls both cross the Desktop edge.
const desktopOnlyImport =
  /(?:from\s+|import\s*\(\s*)["'](?:@tauri-apps\/|@maiaos\/sdk)/u;
const desktopAdapterImport =
  /(?:from\s+|import\s*\(\s*)["'](?:[^"']*\/desktop\/|\.{1,2}\/(?:[^"']*\/)?desktop["'])/u;

/** @param {Array<[string, string]>} sources */
function assertTerminalImportOwners(sources) {
  const xtermOwners = sources.flatMap(([file, source]) =>
    /(?:from\s+|import\s*\()['"]@xterm\//u.test(source)
      ? [path.relative(clientDirectory, file)]
      : [],
  );
  assert.deepEqual(xtermOwners, [
    "src/features/terminal/renderer/xterm-renderer.web.tsx",
  ]);
  const desktopBoundary = `${path.join(sourceDirectory, "platform/desktop")}${path.sep}`;
  sources.forEach(([file, source]) => {
    assert.doesNotMatch(source, /@maiaos\/sdk\/node/u, file);
    if (file.startsWith(desktopBoundary)) return;
    assert.doesNotMatch(source, desktopOnlyImport, file);
    if (!desktopProjections.has(file)) {
      assert.doesNotMatch(source, desktopAdapterImport, file);
    }
  });
}

void test("the client pins shared VLLNT UI packages to exact published versions", async () => {
  const shared = Object.entries(await readClientDependencies()).filter(
    ([name]) => name.startsWith("@vllnt/ui"),
  );
  assert.notEqual(shared.length, 0, "the client consumes @vllnt/ui-core");
  assert.deepEqual(
    shared.filter(
      ([, specifier]) =>
        !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u.test(String(specifier)),
    ),
    [],
    "pin @vllnt/ui* to an exact published version (no range, link:, file: or git ref)",
  );
});

void test("the client admits only the pinned Tamagui core surface", async () => {
  /** @type {unknown} */
  const parsedManifest = JSON.parse(
    await readFile(path.join(clientDirectory, "package.json"), "utf8"),
  );
  const manifest = requireRecord(parsedManifest);
  const tamaguiDependencies = Object.entries({
    ...requireRecord(manifest.dependencies),
    ...requireRecord(manifest.devDependencies),
  }).filter(([name]) => name === "tamagui" || name.startsWith("@tamagui/"));
  assert.deepEqual(tamaguiDependencies, [["@tamagui/core", "catalog:"]]);

  const workspace = await readFile(
    path.join(repositoryDirectory, "pnpm-workspace.yaml"),
    "utf8",
  );
  assert.match(workspace, /^\s+"@tamagui\/core": 2\.7\.4$/mu);
  assert.doesNotMatch(
    workspace,
    /^\s+(?:tamagui|"@tamagui\/(?:babel-plugin|config)"): /mu,
  );
});

void test("the production renderer removes unused ESM without a second compiler", async () => {
  /** @type {unknown} */
  const parsedManifest = JSON.parse(
    await readFile(path.join(clientDirectory, "package.json"), "utf8"),
  );
  const manifest = requireRecord(parsedManifest);
  const scripts = requireRecord(manifest.scripts);
  assert.equal(
    scripts.build,
    "EXPO_UNSTABLE_METRO_OPTIMIZE_GRAPH=1 EXPO_UNSTABLE_TREE_SHAKING=1 expo export --platform web --output-dir dist && node scripts/voice-export-architecture.test.mjs",
  );
});

void test("the dependency-gated shell contains no eager terminal emulator", async () => {
  const dependencies = await readClientDependencies();
  assert.equal(dependencies["@xterm/xterm"], "6.0.0");
  assert.equal(dependencies["@maiaos/client-core"], "workspace:*");
  assert.equal(dependencies["@maiaos/platform-services"], undefined);
  assert.equal(dependencies["@tauri-apps/api"], "2.11.1");
  assert.equal(dependencies["@maiaos/sdk"], "workspace:*");

  const sources = await readClientSources();
  assertTerminalImportOwners(sources);
  const lazyBoundary = sources.find(([file]) =>
    file.endsWith("src/features/terminal/renderer/renderer.web.tsx"),
  );
  assert.ok(lazyBoundary !== undefined);
  assert.match(
    lazyBoundary[1],
    /lazy\(async \(\) => \{\s+const module = await import\("\.\/xterm-renderer\.web"\)/u,
  );
});

void test("terminal renderer owns teardown without a redundant client runtime", async () => {
  const [renderer, provider] = await Promise.all([
    readClientSource("src/features/terminal/renderer/xterm-renderer.web.tsx"),
    readClientSource("src/features/terminal/session/client-provider.tsx"),
  ]);
  assertRendererTeardown(renderer);
  assert.match(provider, /readonly service: TerminalClientService/u);
  assert.doesNotMatch(provider, /ManagedRuntime|Layer\./u);
});

void test("the WebKit renderer keeps the three Effect boundaries on the verified untraced API", async () => {
  const boundaries = await Promise.all(
    [
      "src/features/terminal/session/use-connection.ts",
      "src/features/terminal/session/use-controller.ts",
      "src/features/terminal/session/use-mutations.ts",
    ].map(readClientSource),
  );
  boundaries.forEach((source) => {
    assert.match(source, /Effect\.fnUntraced/u);
    assert.doesNotMatch(source, /Effect\.fn\(/u);
  });
});

void test("one typed config owns design values and feature models stay presentation-free", async () => {
  const files = await sourceFiles(sourceDirectory);
  /** @type {Array<[string, string]>} */
  const sources = await Promise.all(
    files.map(async (file) => [file, await readFile(file, "utf8")]),
  );
  const createTamaguiOwners = sources.filter(([, source]) =>
    source.includes("createTamagui("),
  );
  assert.deepEqual(
    createTamaguiOwners.map(([file]) => file),
    [configPath],
  );
  sources.forEach(assertSourceArchitecture);
  assertSharedTokenOwner(sources);
  assertReactDomBoundaryOwners(sources);
  assertReactNativeBoundaryOwners(sources);

  const themeEntry = await readFile(
    path.join(sourceDirectory, "ui/theme/index.ts"),
    "utf8",
  );
  assert.match(
    themeEntry,
    /export \{[^}]*\blightColors\b[^}]*\bspace\b[^}]*\} from "\.\/tamagui\.config";/u,
  );
  assert.doesNotMatch(themeEntry, /(?:createTokens|const\s+\w+\s*=)/u);
});
