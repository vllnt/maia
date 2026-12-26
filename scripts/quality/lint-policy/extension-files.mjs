import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

import { extensionFindings } from "../../../packages/protocol/src/extension/findings.ts";

/**
 * Each extension holds what its `extension.json` declares and no more
 * (extensions/README.md). The rule is `@maiaos/protocol/extension`'s
 * `extensionFindings`, read here from its source, which imports nothing, so
 * the lint policy runs it before any build; this adapter walks the working
 * tree, decodes each manifest and hands it each folder.
 */

const container = "extensions";
const manifestFile = "extension.json";

/** The package's dot folders, dependencies and coverage report. @param {string} name */
const isSkipped = (name) =>
  name.startsWith(".") || name === "coverage" || name === "node_modules";

/** @param {string} root @param {string} folder */
const entriesOf = (root, folder) =>
  readdirSync(join(root, folder), { withFileTypes: true })
    .filter((entry) => !isSkipped(entry.name))
    .toSorted((left, right) => left.name.localeCompare(right.name));

/**
 * The decoded manifest; nothing for a manifest that is absent or not JSON.
 * @param {string} root @param {string} folder
 * @returns {unknown}
 */
const readManifest = (root, folder) => {
  try {
    return JSON.parse(readFileSync(join(root, folder, manifestFile), "utf8"));
  } catch {
    return;
  }
};

/** @param {string} root @param {string} folder */
const filesOf = (root, folder) =>
  readdirSync(join(root, folder), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) =>
      relative(
        join(root, folder),
        join(entry.parentPath, entry.name),
      ).replaceAll("\\", "/"),
    )
    .toSorted();

/**
 * Every finding of every extension under `root`, and each file that sits
 * in a publisher's folder outside an extension.
 * @param {string} root
 * @returns {ReadonlyArray<string>}
 */
export const checkExtensionFiles = (root) =>
  existsSync(join(root, container))
    ? entriesOf(root, container)
        .filter((publisher) => publisher.isDirectory())
        .flatMap((publisher) =>
          entriesOf(root, `${container}/${publisher.name}`).flatMap((entry) => {
            const folder = `${container}/${publisher.name}/${entry.name}`;
            return entry.isDirectory()
              ? extensionFindings({
                  files: filesOf(root, folder),
                  folder,
                  manifest: readManifest(root, folder),
                })
              : [
                  `${folder}: sits outside an extension; move it into ${container}/${publisher.name}/<name>/`,
                ];
          }),
        )
    : [];
