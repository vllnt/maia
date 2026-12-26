import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, expect, test } from "vitest";

import { buildStandaloneExecutable } from "../../../../scripts/lib/release/standalone-executable.mjs";

import { bundlePanel } from "./bundle-panel.mjs";

/** @type {string} */
let root;
/** @type {string} */
let panelBuild;
/** @type {string} */
let outputDirectory;

/** @param {ReadonlyArray<string>} inputs the source files the build bundled, relative to the build */
const writeModuleInputs = (inputs) => {
  writeFileSync(join(panelBuild, "module-inputs.json"), JSON.stringify(inputs));
};

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "maia-bundle-panel-"));
  panelBuild = join(root, "apps/panel/dist");
  outputDirectory = join(root, "services/node/dist/bin");
  mkdirSync(join(panelBuild, "assets"), { recursive: true });
  mkdirSync(outputDirectory, { recursive: true });
  writeFileSync(join(panelBuild, "index.html"), "<!doctype html>");
  writeFileSync(join(panelBuild, "assets/index-abc123.js"), "export {};");
  writeFileSync(join(panelBuild, "assets/index-abc123.css"), "body{}");
  writeModuleInputs([
    "../../../node_modules/panel-lib/index.js",
    "../src/bin/main.tsx",
  ]);
});
afterEach(() => {
  rmSync(root, { force: true, recursive: true });
});

const bundle = (releaseBuild = false) =>
  bundlePanel({ outputDirectory, panelBuild, releaseBuild });

test("copies the page and its hashed assets into panel/ beside the executable", () => {
  bundle();
  expect(readFileSync(join(outputDirectory, "panel/index.html"), "utf8")).toBe(
    "<!doctype html>",
  );
  expect(
    readFileSync(join(outputDirectory, "panel/assets/index-abc123.js"), "utf8"),
  ).toBe("export {};");
  expect(
    existsSync(join(outputDirectory, "panel/assets/index-abc123.css")),
  ).toBe(true);
});

test("copies the page and assets alone, not the list or any other file of the build", () => {
  writeFileSync(join(panelBuild, "stray.txt"), "not part of the page");
  bundle();
  expect(existsSync(join(outputDirectory, "panel/module-inputs.json"))).toBe(
    false,
  );
  expect(existsSync(join(outputDirectory, "panel/stray.txt"))).toBe(false);
});

test("returns the source files the copied build bundled, as absolute paths", () => {
  expect(bundle()).toEqual([
    join(root, "node_modules/panel-lib/index.js"),
    join(root, "apps/panel/src/bin/main.tsx"),
  ]);
});

test("replaces a stale copy instead of merging into it", () => {
  mkdirSync(join(outputDirectory, "panel/assets"), { recursive: true });
  writeFileSync(join(outputDirectory, "panel/assets/index-old000.js"), "old");
  writeFileSync(join(outputDirectory, "panel/old-notes.txt"), "old");
  bundle();
  expect(
    existsSync(join(outputDirectory, "panel/assets/index-old000.js")),
  ).toBe(false);
  expect(existsSync(join(outputDirectory, "panel/old-notes.txt"))).toBe(false);
  expect(existsSync(join(outputDirectory, "panel/index.html"))).toBe(true);
});

test("ships no panel when a development build has none, and removes a stale copy", () => {
  mkdirSync(join(outputDirectory, "panel"), { recursive: true });
  writeFileSync(join(outputDirectory, "panel/index.html"), "stale");
  rmSync(join(panelBuild, "index.html"));
  expect(bundle()).toBeUndefined();
  expect(existsSync(join(outputDirectory, "panel"))).toBe(false);
  expect(
    bundlePanel({
      outputDirectory,
      panelBuild: join(root, "absent"),
      releaseBuild: false,
    }),
  ).toBeUndefined();
  expect(existsSync(join(outputDirectory, "panel"))).toBe(false);
});

test("fails a release build that has no panel build", () => {
  rmSync(join(panelBuild, "index.html"));
  expect(() => bundle(true)).toThrow(/release build ships the local panel/u);
  expect(existsSync(join(outputDirectory, "panel"))).toBe(false);
});

test("fails, and copies nothing, when the build did not list what it bundled", () => {
  rmSync(join(panelBuild, "module-inputs.json"));
  expect(() => bundle()).toThrow(/module-inputs\.json is missing/u);
  expect(existsSync(join(outputDirectory, "panel"))).toBe(false);
  writeFileSync(join(panelBuild, "module-inputs.json"), '{"not":"a list"}');
  expect(() => bundle()).toThrow(/must list source file paths/u);
  expect(existsSync(join(outputDirectory, "panel"))).toBe(false);
});

/**
 * The Node's notices come from the same producer as for the bundle: a panel
 * package without a notice fails the build the way a bundled package would.
 * @param {boolean} withNotice
 */
const buildNodeWithPanelPackage = (withNotice) => {
  const library = join(root, "node_modules/panel-lib");
  mkdirSync(library, { recursive: true });
  writeFileSync(
    join(library, "package.json"),
    JSON.stringify({ license: "MIT", name: "panel-lib", version: "2.0.0" }),
  );
  writeFileSync(join(library, "index.js"), "export {};");
  if (withNotice) writeFileSync(join(library, "LICENSE"), "Panel license");
  mkdirSync(join(root, "src"), { recursive: true });
  writeFileSync(
    join(root, "package.json"),
    JSON.stringify({ name: "@maiaos/node-test", version: "0.0.0" }),
  );
  writeFileSync(join(root, "src/bin.ts"), "export {};");
  return buildStandaloneExecutable({
    artifactName: "node-test",
    bundledInputs: bundle(),
    displayName: "Node Test",
    embeddedVersionIdentifier: "NODE_TEST_VERSION",
    entryPoint: "src/bin.ts",
    generatorPath: "services/node/scripts/bundle/bundle-panel.test.mjs",
    packageDirectory: root,
    repositoryRoot: root,
  });
};

test("a panel package without a notice fails the build like a bundled package would", async () => {
  await expect(buildNodeWithPanelPackage(false)).rejects.toThrow(
    /panel-lib does not ship a license or notice file/u,
  );
});

test("a panel package with a notice reaches the Node's notices and SBOM", async () => {
  await buildNodeWithPanelPackage(true);
  const output = join(root, "dist/bin");
  expect(readFileSync(join(output, "node-test.NOTICES.txt"), "utf8")).toMatch(
    /panel-lib 2\.0\.0[\s\S]*Panel license/u,
  );
  expect(readFileSync(join(output, "node-test.cdx.json"), "utf8")).toContain(
    "pkg:npm/panel-lib@2.0.0",
  );
});
