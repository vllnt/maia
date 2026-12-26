import { join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath, URL } from "node:url";

import {
  foldLibraryGates,
  releaseBuildFromEnvironment,
  sourceCommitFromEnvironment,
} from "../../../scripts/lib/release/release-build.mjs";
import {
  buildStandaloneExecutable,
  npmPackageVersionOverrideFromEnvironment,
} from "../../../scripts/lib/release/standalone-executable.mjs";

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

await buildStandaloneExecutable({
  artifactName: "maia",
  compressPayload: true,
  displayName: "Maia CLI",
  embeddedDefineValues: Object.fromEntries([
    ["MAIA_CLI_COMMIT", sourceCommitFromEnvironment(process.env)],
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
