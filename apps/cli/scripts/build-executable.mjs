import { join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath, URL } from "node:url";

import {
  foldLibraryGates,
  releaseBuildFromEnvironment,
} from "../../../scripts/lib/release-build.mjs";
import {
  buildStandaloneExecutable,
  npmPackageVersionOverrideFromEnvironment,
} from "../../../scripts/lib/standalone-executable.mjs";

const packageDirectory = fileURLToPath(new URL("../", import.meta.url));
const releaseBuild = releaseBuildFromEnvironment(process.env);

/**
 * The import `@maiaos/agent` of the interactive agent and the login providers,
 * which stays external. esbuild also leaves every subpath of a plain external
 * package out of the bundle; this wildcard (an empty prefix and the suffix
 * `@maiaos/agent`) matches the entry alone, so `@maiaos/agent/config` is
 * bundled and a Node-backed command needs nothing installed beside the
 * executable.
 */
const AGENT_ENTRY = "*@maiaos/agent";

/**
 * The source commit `maia version --json` reports: a release build sets
 * `MAIA_CLI_BUILD_COMMIT` to the full 40-hex commit; other builds omit it.
 * @param {NodeJS.ProcessEnv} environment
 * @returns {string | undefined}
 */
const buildCommit = (environment) => {
  const commit = environment.MAIA_CLI_BUILD_COMMIT ?? "";
  if (commit !== "" && !/^[0-9a-f]{40}$/u.test(commit))
    throw new TypeError("MAIA_CLI_BUILD_COMMIT must be a full 40-hex commit.");
  return commit === "" ? undefined : commit;
};

await buildStandaloneExecutable({
  artifactName: "maia",
  compressPayload: true,
  displayName: "Maia CLI",
  embeddedDefineValues: Object.fromEntries([
    ["MAIA_CLI_COMMIT", buildCommit(process.env)],
  ]),
  embeddedNodeVersionIdentifier: "MAIA_CLI_NODE_VERSION",
  embeddedVersionIdentifier: "MAIA_CLI_VERSION",
  entryPoint: "src/bin/maia.ts",
  external: ["@earendil-works/pi-tui", AGENT_ENTRY],
  generatorPath: "apps/cli/scripts/build-executable.mjs",
  legacyArtifacts: ["maia.js", "maia.js.map"],
  packageDirectory,
  packageVersionOverride: npmPackageVersionOverrideFromEnvironment(process.env),
  releaseBuild,
  repositoryRoot: resolve(packageDirectory, "../.."),
});

// The package also ships the library entry the `tsc` build wrote.
if (releaseBuild) await foldLibraryGates(join(packageDirectory, "dist"));
