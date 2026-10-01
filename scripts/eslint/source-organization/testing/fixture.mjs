import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { describeSourceFile, diskFileSystem } from "../source-file/index.mjs";

/**
 * @typedef {import("../source-file/source-file.mjs").FileSystem} FileSystem
 * @typedef {import("../source-file/violation.mjs").SourceRule} SourceRule
 */

/** @param {string} root @param {string} file @param {string} [content] */
export const put = (root, file, content = "export const value = 1;\n") => {
  const path = join(root, file);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
  return path;
};

/** @param {string} root @param {ReadonlyArray<string>} files */
export const putAll = (root, files) => {
  files.forEach((file) => {
    put(root, file);
  });
};

/**
 * Runs `callback` in a fresh temporary tree and always removes it.
 * @template T
 * @param {(root: string) => T | Promise<T>} callback
 * @returns {Promise<T>}
 */
export const withFixture = async (callback) => {
  const root = mkdtempSync(join(tmpdir(), "maia-source-organization-"));
  try {
    return await callback(root);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
};

/** @param {string} template @param {Readonly<Record<string, string>>} [data] */
const render = (template, data = {}) =>
  template.replaceAll(
    /\{\{\s*(\w+)\s*\}\}/gu,
    (_, /** @type {string} */ name) => String(data[name]),
  );

/**
 * Checks one on-disk fixture file with a rule, without ESLint or a baseline.
 * @param {SourceRule} rule
 * @param {Readonly<{ file: string; fileSystem?: FileSystem; root: string }>} input
 */
export const checkFile = (
  rule,
  { file, fileSystem = diskFileSystem, root },
) => {
  const filename = join(root, file);
  const source = describeSourceFile(filename);
  if (!source) throw new Error(`${file} is not a covered source file.`);
  return rule
    .check({ fileSystem, source, text: readFileSync(filename, "utf8") })
    .map(({ count, key, reports, suppressible }) => ({
      count,
      key,
      messages: reports.map(({ data, messageId }) =>
        render(rule.messages[messageId] ?? messageId, data),
      ),
      suppressible,
    }));
};

/** @param {SourceRule} rule @param {Readonly<{ file: string; root: string }>} input */
export const violationKeys = (rule, input) =>
  checkFile(rule, input).map(({ count, key }) => `${key} x${String(count)}`);
