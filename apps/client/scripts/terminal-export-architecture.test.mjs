import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const clientDirectory = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const exportDirectory = path.join(clientDirectory, "dist");

/**
 * @param {string} directory
 * @returns {Promise<string[]>}
 */
async function artifactFiles(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const nested = await Promise.all(
    entries.map(async (entry) => {
      const entryPath = path.join(directory, entry.name);
      if (entry.isDirectory()) return artifactFiles(entryPath);
      return /\.(?:css|html|js)$/u.test(entry.name) ? [entryPath] : [];
    }),
  );
  return nested.flat();
}

const indexHtml = await readFile(
  path.join(exportDirectory, "index.html"),
  "utf8",
);
const initialReferences = [
  ...indexHtml.matchAll(/(?:src|href)=["']([^"']+)["']/gu),
]
  .flatMap((match) => (match[1] === undefined ? [] : [match[1]]))
  .filter(
    (reference) => reference.startsWith("/") && !reference.startsWith("//"),
  )
  .map((reference) => path.join(exportDirectory, reference));
const initialArtifacts = await Promise.all(
  initialReferences.map(
    async (file) => /** @type {const} */ ([file, await readFile(file, "utf8")]),
  ),
);
const exportedFiles = await artifactFiles(exportDirectory);
const allArtifacts = await Promise.all(
  exportedFiles.map(
    async (file) => /** @type {const} */ ([file, await readFile(file, "utf8")]),
  ),
);
const xtermArtifacts = allArtifacts.filter(([, source]) =>
  /data-maia-xterm-structural-v1|\.xterm-helper-textarea/u.test(source),
);

assert.ok(
  xtermArtifacts.length > 0,
  "the lazy export must contain xterm and its structural CSS",
);
initialArtifacts.forEach(([file, source]) => {
  assert.doesNotMatch(
    source,
    /data-maia-xterm-structural-v1|\.xterm-helper-textarea/u,
    `${path.relative(exportDirectory, file)} eagerly contains xterm or its structural CSS`,
  );
});
