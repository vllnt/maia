import { spawnSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { RELEASE_PACKAGES } from "../../release/npm-packages.mjs";
import { REPOSITORY_ROOT } from "../onboarding/drive.mjs";

/**
 * This checkout's build packed as the public npm packages, so the quick
 * start's install line can put it on a machine in place of the published
 * canary. `pnpm pack` turns each `workspace:*` dependency into the source
 * version, which no registry holds, and `pnpm add -g` reads no `overrides`;
 * so each tarball's dependencies on the other public packages point at
 * their tarballs (`file:`) instead, and a global add of the CLI and Node
 * tarballs installs this build alone.
 */

/**
 * The manifest with every dependency on a public package pointed at that
 * package's tarball; a public package without a tarball throws.
 * @param {Record<string, unknown>} manifest @param {ReadonlyMap<string, string>} tarballs package ID to tarball path
 * @returns {Record<string, unknown>}
 */
export const pointAtTarballs = (manifest, tarballs) => {
  const pointed = (/** @type {unknown} */ dependencies) =>
    Object.fromEntries(
      Object.entries(
        /** @type {Record<string, string>} */ (dependencies ?? {}),
      ).map(([id, spec]) => {
        if (!RELEASE_PACKAGES.some((entry) => entry.id === id))
          return [id, spec];
        const tarball = tarballs.get(id);
        if (tarball === undefined) throw new Error(`no tarball of ${id}`);
        return [id, `file:${tarball}`];
      }),
    );
  return Object.fromEntries(
    Object.entries(manifest).map(([key, value]) => [
      key,
      ["dependencies", "optionalDependencies", "peerDependencies"].includes(key)
        ? pointed(value)
        : value,
    ]),
  );
};

/** Runs a command; a failure names it. @param {string} command @param {ReadonlyArray<string>} arguments_ */
const run = (command, arguments_) => {
  const result = spawnSync(command, arguments_, {
    cwd: REPOSITORY_ROOT,
    encoding: "utf8",
    timeout: 300_000,
  });
  if (result.status !== 0)
    throw new Error(
      `${command} ${arguments_.join(" ")} exited ${String(result.status)}: ${(result.stderr ?? "").trim().slice(-300)}`,
    );
  return result.stdout;
};

/**
 * Rewrites one tarball's manifest in place, when it depends on another
 * public package; any other tarball keeps its bytes, since the Node checks
 * the digest of the agent package it runs.
 * @param {string} tarball @param {string} unpacked an empty folder @param {ReadonlyMap<string, string>} tarballs
 */
const repoint = async (tarball, unpacked, tarballs) => {
  await mkdir(unpacked);
  run("tar", ["-xzf", tarball, "-C", unpacked]);
  const path = join(unpacked, "package", "package.json");
  /** @type {Record<string, unknown>} */
  const manifest = JSON.parse(await readFile(path, "utf8"));
  const pointed = pointAtTarballs(manifest, tarballs);
  if (JSON.stringify(pointed) === JSON.stringify(manifest)) return;
  await writeFile(path, `${JSON.stringify(pointed, undefined, 2)}\n`);
  run("tar", ["-czf", tarball, "-C", unpacked, "package"]);
};

/**
 * Packs every public package of this checkout's build into `folder` and
 * points their dependencies on each other at the tarballs. Build first.
 * @param {string} folder an empty folder
 * @returns {Promise<ReadonlyMap<string, string>>} package ID to tarball path
 */
export const packBuild = async (folder) => {
  const packed = join(folder, "packed");
  await mkdir(packed);
  const tarballs = new Map(
    RELEASE_PACKAGES.map(({ directory, id }) => {
      /** @type {{ filename?: unknown }} */
      const output = JSON.parse(
        run("pnpm", [
          "--dir",
          join(REPOSITORY_ROOT, directory),
          "pack",
          "--json",
          "--pack-destination",
          packed,
        ]),
      );
      return [id, String(output.filename)];
    }),
  );
  await Promise.all(
    [...tarballs.values()].map((tarball, index) =>
      repoint(tarball, join(folder, `unpacked-${String(index)}`), tarballs),
    ),
  );
  return tarballs;
};
