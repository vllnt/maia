import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import process from "node:process";
import test from "node:test";

import { repositoryRoot } from "../dev/environment.mjs";

import {
  assertInstalledVersions,
  installedReleasePaths,
  parseLifecycleJson,
  releaseDependencies,
  writeInstallProject,
} from "./installed-lifecycle.mjs";
import { RELEASE_PACKAGES } from "./npm-packages.mjs";

/**
 * @typedef {{ bin?: Record<string, string>; exports?: Record<string, { import?: string }> }} PackageManifest
 */

/** @param {string} root @param {string} name @param {string} path */
const packageFile = (root, name, path) =>
  join(root, "node_modules", "@maiaos", name, path);

/** @param {string} directory */
const manifest = (directory) =>
  /** @type {PackageManifest} */ (
    parseLifecycleJson(
      readFileSync(join(repositoryRoot, directory, "package.json"), "utf8"),
      directory,
    )
  );

void test("derives only normalized installed package entrypoints", () => {
  const root = join(process.cwd(), "fixture");
  assert.deepEqual(installedReleasePaths(root), {
    cli: packageFile(root, "cli", "dist/bin/maia.mjs"),
    node: packageFile(root, "node", "dist/bin/maia-node.mjs"),
    root,
    sdk: packageFile(root, "sdk", "dist/node/index.js"),
  });
  assert.throws(
    () => installedReleasePaths("relative"),
    /absolute and normalized/u,
  );
});

void test("expects the entrypoints the packages publish", () => {
  const paths = installedReleasePaths("/installed");
  const sdk = manifest("packages/sdk").exports?.["./node"]?.import ?? "";
  const cli = manifest("apps/cli").bin?.maia ?? "";
  const node = manifest("services/node").bin?.["maia-node"] ?? "";
  assert.equal(paths.sdk, packageFile("/installed", "sdk", sdk));
  assert.equal(paths.cli, packageFile("/installed", "cli", cli));
  assert.equal(paths.node, packageFile("/installed", "node", node));
});

void test("accepts bounded object JSON and rejects invalid lifecycle output", () => {
  assert.deepEqual(parseLifecycleJson('{"ok":true}', "fixture"), { ok: true });
  assert.throws(() => parseLifecycleJson("[]", "fixture"), /bounded JSON/u);
  assert.throws(
    () => parseLifecycleJson("not-json", "fixture"),
    /bounded JSON/u,
  );
  assert.throws(
    () => parseLifecycleJson(`{"value":"${"x".repeat(70 * 1024)}"}`, "fixture"),
    /output bound/u,
  );
});

/** @param {string} root @param {string} version @param {string} reported */
const writeInstall = (root, version, reported) => {
  RELEASE_PACKAGES.forEach(({ id }) => {
    const directory = join(root, "node_modules", id);
    mkdirSync(directory, { recursive: true });
    writeFileSync(
      join(directory, "package.json"),
      JSON.stringify({ name: id, version }),
    );
  });
  const { cli, node } = installedReleasePaths(root);
  [cli, node].forEach((bin) => {
    mkdirSync(dirname(bin), { recursive: true });
    writeFileSync(bin, `console.log(${JSON.stringify(reported)});\n`);
  });
};

void test("installs every public package at the release version", () => {
  const version = "0.1.0-nightly.20261023.1";
  assert.deepEqual(
    releaseDependencies({ directory: undefined, version }),
    Object.fromEntries(RELEASE_PACKAGES.map(({ id }) => [id, version])),
  );
});

/**
 * pnpm with its own home and none of the caller's configuration.
 * @param {string} work @param {string} cwd @param {ReadonlyArray<string>} arguments_
 */
const pnpm = (work, cwd, arguments_) => {
  const environment = Object.fromEntries(
    Object.entries(process.env).filter(
      ([name]) => !/^p?npm_config_/iu.test(name),
    ),
  );
  const result = spawnSync("pnpm", arguments_, {
    cwd,
    encoding: "utf8",
    env: {
      ...environment,
      ["HOME"]: join(work, "home"),
      ["XDG_CACHE_HOME"]: join(work, "home", "cache"),
      ["XDG_CONFIG_HOME"]: join(work, "home", "config"),
      ["XDG_DATA_HOME"]: join(work, "home", "data"),
    },
  });
  assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
};

/**
 * Packs a fixture `@maiaos/<name>` into `work` and returns its tarball.
 * @param {string} work @param {string} name @param {Record<string, string>} dependencies
 */
const packFixture = (work, name, dependencies) => {
  const source = join(work, name);
  mkdirSync(source);
  writeFileSync(
    join(source, "package.json"),
    JSON.stringify({ dependencies, name: `@maiaos/${name}`, version: "1.0.0" }),
  );
  pnpm(work, source, ["pack", "--pack-destination", work]);
  return join(work, `maiaos-${name}-1.0.0.tgz`);
};

void test("pins every release package, and their links, to its tarball", (context) => {
  const work = mkdtempSync(join(tmpdir(), "maia-pin-"));
  context.after(() => {
    rmSync(work, { force: true, recursive: true });
  });
  const protocol = packFixture(work, "protocol", {});
  const sdk = packFixture(work, "sdk", { ["@maiaos/protocol"]: "1.0.0" });
  const root = join(work, "project");
  writeInstallProject(root, {
    ["@maiaos/protocol"]: `file:${protocol}`,
    ["@maiaos/sdk"]: `file:${sdk}`,
  });
  pnpm(work, root, ["install", "--offline", "--ignore-scripts"]);
  const installedSdk = realpathSync(packageFile(root, "sdk", "."));
  assert.ok(
    existsSync(join(dirname(installedSdk), "protocol", "package.json")),
  );
});

void test("checks every installed package and the maia it runs", (context) => {
  const root = mkdtempSync(join(tmpdir(), "maia-installed-"));
  context.after(() => {
    rmSync(root, { force: true, recursive: true });
  });
  const version = "0.1.0-nightly.20261022.3";
  writeInstall(root, version, version);
  assertInstalledVersions(root, version);
  writeInstall(root, version, "0.1.0-canary.9");
  assert.throws(() => {
    assertInstalledVersions(root, version);
  }, /maia reported 0\.1\.0-canary\.9/u);
  writeInstall(root, "0.1.0-canary.9", version);
  assert.throws(() => {
    assertInstalledVersions(root, version);
  }, /@maiaos\/protocol installed 0\.1\.0-canary\.9/u);
});
