import { createHash } from "node:crypto";
import { chmod, copyFile, mkdir, readFile } from "node:fs/promises";
import { dirname, relative, resolve, sep } from "node:path";
import { env } from "node:process";
import { fileURLToPath, URL } from "node:url";

import { pinnedSourceRevision } from "../bundle/source-revision.mjs";

const packageDirectory = fileURLToPath(new URL("../../", import.meta.url));
const repositoryRoot = resolve(packageDirectory, "../..");

/**
 * @typedef {Readonly<{
 *   artifact: Readonly<{ path: string; sha256: string }>;
 *   protocolVersion: number;
 *   source?: Readonly<{ revision?: string }>;
 *   targetTriple: string;
 * }>} PrebuiltMetadata
 */

/** @param {string} path */
const repositoryPath = (path) =>
  relative(repositoryRoot, path).split(sep).join("/");

/** @param {string} path */
const sha256 = async (path) =>
  createHash("sha256")
    .update(await readFile(path))
    .digest("hex");

/**
 * @param {PrebuiltMetadata} metadata
 * @param {Readonly<{ resolvedOutput: string; sourcePath: string; target: string }>} placement
 */
const assertPrebuiltIdentity = async (
  metadata,
  { resolvedOutput, sourcePath, target },
) => {
  if (
    metadata.targetTriple !== target ||
    metadata.protocolVersion !== 3 ||
    metadata.artifact.path !== repositoryPath(resolvedOutput) ||
    metadata.artifact.sha256 !== (await sha256(sourcePath))
  ) {
    throw new Error(
      `The prebuilt ${target} process host does not match its build metadata or output path.`,
    );
  }
  const pinned = pinnedSourceRevision(env);
  if (pinned !== undefined && metadata.source?.revision !== pinned) {
    throw new Error(
      `The prebuilt ${target} process host was not built from the pinned release revision ${pinned}.`,
    );
  }
};

/**
 * Places a helper another machine compiled for `target` (`--output` at the
 * same repository path) so this machine can bundle a Node that carries it: a
 * linux-x64 helper for `maia-node remote install`, a darwin-arm64 helper from
 * a macOS runner. The binary must match the digest in its build metadata, and
 * a release that pins `MAIA_SOURCE_REVISION` rejects a helper that another
 * commit produced; the bundle step then checks the sources against the
 * metadata too.
 * @param {string} sourcePath @param {string} outputPath @param {string} target
 * @returns {Promise<PrebuiltMetadata>}
 */
export const placePrebuiltProcessHost = async (
  sourcePath,
  outputPath,
  target,
) => {
  const resolvedOutput = resolve(outputPath);
  /** @type {PrebuiltMetadata} */
  const metadata = JSON.parse(
    await readFile(`${sourcePath}.build.json`, "utf8"),
  );
  await assertPrebuiltIdentity(metadata, {
    resolvedOutput,
    sourcePath,
    target,
  });
  await mkdir(dirname(resolvedOutput), { mode: 0o700, recursive: true });
  await copyFile(sourcePath, resolvedOutput);
  await chmod(resolvedOutput, 0o700);
  await copyFile(`${sourcePath}.build.json`, `${resolvedOutput}.build.json`);
  return metadata;
};
