import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const desktopRoot = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../..",
);
export const repositoryRoot = resolve(desktopRoot, "../..");
export const tauriRoot = resolve(desktopRoot, "src-tauri");

/**
 * @param {unknown} value
 * @returns {Record<string, unknown>}
 */
export const objectValue = (value) => {
  assert.ok(value !== null && typeof value === "object");
  assert.equal(Array.isArray(value), false);
  return /** @type {Record<string, unknown>} */ (value);
};

/** @param {unknown} value */
export const stringValue = (value) => {
  assert.equal(typeof value, "string");
  return /** @type {string} */ (value);
};

/** @param {unknown} value */
export const stringArray = (value) => {
  assert.ok(Array.isArray(value));
  assert.ok(value.every((item) => typeof item === "string"));
  return /** @type {Array<string>} */ (value);
};

/** @param {string} path */
export const readJsonObject = (path) => {
  const value = /** @type {unknown} */ (JSON.parse(readFileSync(path, "utf8")));
  return objectValue(value);
};

/** @param {string} relative */
export const readTauriSource = (relative) =>
  readFileSync(resolve(tauriRoot, relative), "utf8");
