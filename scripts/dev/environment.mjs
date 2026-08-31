import { Buffer } from "node:buffer";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { runChecked } from "../lib/process.mjs";

/**
 * @typedef {Readonly<{
 *   engines: Readonly<{ node: string }>;
 *   packageManager: string;
 * }>} RepositoryManifest
 */

export const repositoryRoot = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../..",
);

/**
 * @typedef {Readonly<{
 *   channel: string;
 *   components: ReadonlyArray<string>;
 *   profile: string;
 * }>} DesktopRustToolchain
 */

/** @param {unknown} value @returns {value is RepositoryManifest} */
const isRepositoryManifest = (value) => {
  if (typeof value !== "object" || !value) return false;
  const candidate = /** @type {Record<string, unknown>} */ (value);
  const engines = candidate.engines;
  if (typeof engines !== "object" || !engines) return false;
  const engineValues = /** @type {Record<string, unknown>} */ (engines);
  return (
    typeof candidate.packageManager === "string" &&
    typeof engineValues.node === "string"
  );
};

/** @param {string} [root] */
export const readManifest = (root = repositoryRoot) => {
  const parsed = /** @type {unknown} */ (
    JSON.parse(readFileSync(resolve(root, "package.json"), "utf8"))
  );
  if (!isRepositoryManifest(parsed)) {
    throw new Error("package.json has an invalid toolchain declaration.");
  }
  return parsed;
};

/** @param {RepositoryManifest} manifest */
export const expectedPnpmVersion = (manifest) => {
  const value = manifest.packageManager;
  if (typeof value !== "string" || !value.startsWith("pnpm@")) {
    throw new Error("package.json must pin packageManager to pnpm@<version>.");
  }
  return value.slice("pnpm@".length);
};

/** @param {string} version */
export const supportsNodeVersion = (version) => {
  return version === "24.19.0";
};

/** @param {string} [root] */
export const installedPnpmVersion = (root = repositoryRoot) => {
  try {
    return runChecked({
      arguments: ["--version"],
      command: "pnpm",
      cwd: root,
    }).trim();
  } catch {
    throw new Error(
      "pnpm is unavailable; install the exact packageManager version from package.json.",
    );
  }
};

/** @param {string} content */
const desktopRustToolchainFields = (content) => ({
  channels: [
    ...content.matchAll(/^channel\s*=\s*"([A-Za-z0-9][A-Za-z0-9._-]*)"\s*$/gmu),
  ],
  componentBlocks: [
    ...content.matchAll(/^components\s*=\s*\[([^\]\r\n]*)\]\s*$/gmu),
  ],
  headerCount: content
    .split("\n")
    .filter((line) => line.trim() === "[toolchain]").length,
  profiles: [
    ...content.matchAll(/^profile\s*=\s*"([A-Za-z0-9][A-Za-z0-9_-]*)"\s*$/gmu),
  ],
});

const desktopRustToolchainLinePattern =
  /^(?:\s*|\s*\[toolchain\]\s*|channel\s*=\s*"[A-Za-z0-9][A-Za-z0-9._-]*"\s*|components\s*=\s*\[[^\]\r\n]*\]\s*|profile\s*=\s*"[A-Za-z0-9][A-Za-z0-9_-]*"\s*)$/u;
const desktopRustComponentsPattern =
  /^\s*"[A-Za-z0-9][A-Za-z0-9_-]*"\s*(?:,\s*"[A-Za-z0-9][A-Za-z0-9_-]*"\s*)*$/u;

/** @param {string} block */
const parseDesktopRustComponents = (block) =>
  desktopRustComponentsPattern.test(block)
    ? [...block.matchAll(/"([^"]+)"/gu)].flatMap((match) =>
        match[1] === undefined ? [] : [match[1]],
      )
    : undefined;

/** @param {string} content @returns {DesktopRustToolchain} */
export const parseDesktopRustToolchain = (content) => {
  const { channels, componentBlocks, headerCount, profiles } =
    desktopRustToolchainFields(content);
  const components = parseDesktopRustComponents(componentBlocks[0]?.[1] ?? "");
  if (
    Buffer.byteLength(content) > 4096 ||
    headerCount !== 1 ||
    channels.length !== 1 ||
    profiles.length !== 1 ||
    componentBlocks.length !== 1 ||
    !content
      .split("\n")
      .every((line) => desktopRustToolchainLinePattern.test(line)) ||
    components === undefined ||
    components.length === 0 ||
    new Set(components).size !== components.length
  ) {
    throw new Error(
      "apps/desktop/rust-toolchain.toml has an invalid pinned toolchain declaration.",
    );
  }
  return {
    channel: channels[0]?.[1] ?? "",
    components,
    profile: profiles[0]?.[1] ?? "",
  };
};

/** @param {string} [root] */
export const readDesktopRustToolchain = (root = repositoryRoot) =>
  parseDesktopRustToolchain(
    readFileSync(resolve(root, "apps/desktop/rust-toolchain.toml"), "utf8"),
  );

/** @param {string} moduleUrl */
export const isDirectRun = (moduleUrl) => {
  const entryPath = process.argv[1];
  return (
    typeof entryPath === "string" &&
    fileURLToPath(moduleUrl) === resolve(entryPath)
  );
};
