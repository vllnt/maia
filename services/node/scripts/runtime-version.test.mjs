import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, expect, test } from "vitest";

import { requirePinnedNodeVersion } from "./runtime-version.mjs";

const roots = /** @type {Array<string>} */ ([]);

/** @param {string} content */
const makeVersionFile = async (content) => {
  const root = await mkdtemp(join(tmpdir(), "maia-runtime-version-"));
  roots.push(root);
  const versionFile = join(root, ".node-version");
  await writeFile(versionFile, content, { encoding: "utf8", mode: 0o600 });
  return versionFile;
};

afterEach(async () => {
  const current = roots.splice(0);
  await Promise.all(
    current.map((root) => rm(root, { force: true, recursive: true })),
  );
});

test("accepts only the exact pinned Node.js version", async () => {
  const versionFile = await makeVersionFile("24.19.0\n");
  await expect(
    requirePinnedNodeVersion({
      actualVersion: "v24.19.0",
      versionFile,
    }),
  ).resolves.toBeUndefined();
  await expect(
    requirePinnedNodeVersion({
      actualVersion: "v24.18.0",
      versionFile,
    }),
  ).rejects.toThrow(
    "The startup benchmark requires Node.js 24.19.0; received v24.18.0.",
  );
});

test("rejects malformed and oversized version files", async () => {
  const malformed = await makeVersionFile("24.19.0\u001B]0;forged\u0007");
  const oversized = await makeVersionFile("2".repeat(33));
  await expect(
    requirePinnedNodeVersion({
      actualVersion: "v24.19.0",
      versionFile: malformed,
    }),
  ).rejects.toThrow("The pinned Node.js version file is invalid.");
  await expect(
    requirePinnedNodeVersion({
      actualVersion: "v24.19.0",
      versionFile: oversized,
    }),
  ).rejects.toThrow("The pinned Node.js version file is invalid.");
});
