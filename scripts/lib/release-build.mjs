import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { transform } from "esbuild";

/**
 * The one build-time flag that compiles the test hooks out: `MAIA_RELEASE_BUILD=1`.
 * Shipped code reads a test hook behind one of two gates that this flag folds
 * away: `process.env.MAIA_TEST_MODE`, the one runtime gate, or the
 * `MAIA_RELEASE_BUILD` identifier, where Effect `Config` reads the hook. The
 * bundler drops each branch behind a folded gate together with the names it
 * reads, and `scripts/release/test-switch-scan.mjs` proves that no hook
 * survives.
 */

const releaseBuildDefines = Object.freeze({
  ["MAIA_RELEASE_BUILD"]: "true",
  ["process.env.MAIA_TEST_MODE"]: "undefined",
});

/**
 * Whether the environment asks for a release build: `1`, or unset, empty or `0`.
 * @param {Readonly<Record<string, string | undefined>>} environment
 */
export const releaseBuildFromEnvironment = (environment) => {
  const flag = environment.MAIA_RELEASE_BUILD ?? "";
  if (flag !== "" && flag !== "0" && flag !== "1") {
    throw new TypeError("MAIA_RELEASE_BUILD must be 1 or unset.");
  }
  return flag === "1";
};

/**
 * The source commit a build embeds for `maia version` and `node.status`: the
 * full commit the release pins in `MAIA_SOURCE_REVISION`, or none when no
 * release does. A pin that is not a full commit hash fails the build.
 * @param {Readonly<Record<string, string | undefined>>} environment
 * @returns {string | undefined}
 */
export const sourceCommitFromEnvironment = (environment) => {
  const commit = environment.MAIA_SOURCE_REVISION ?? "";
  if (commit !== "" && !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u.test(commit)) {
    throw new TypeError("MAIA_SOURCE_REVISION must be a full Git commit hash.");
  }
  return commit === "" ? undefined : commit;
};

/** The bundler defines of a build. @param {boolean} releaseBuild */
export const buildDefines = (releaseBuild) =>
  releaseBuild ? releaseBuildDefines : {};

/** @param {string} directory @returns {ReadonlyArray<string>} */
const libraryFiles = (directory) =>
  readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      return entry.name === "bin" ? [] : libraryFiles(path);
    }
    return entry.name.endsWith(".js") ? [path] : [];
  });

/**
 * Folds the release gates in the `tsc` output of a library entry, which the
 * bundler does not reach, and returns the files it rewrote. The `bin`
 * directory holds the bundles, which the build already folded.
 * @param {string} directory
 */
export const foldLibraryGates = async (directory) => {
  const gated = libraryFiles(directory)
    .map((path) => ({ path, source: readFileSync(path, "utf8") }))
    .filter(({ source }) =>
      Object.keys(releaseBuildDefines).some((name) => source.includes(name)),
    );
  await Promise.all(
    gated.map(async ({ path, source }) => {
      const { code } = await transform(source, {
        define: releaseBuildDefines,
        format: "esm",
        minifySyntax: true,
      });
      writeFileSync(path, code);
    }),
  );
  return gated.map(({ path }) => path);
};
