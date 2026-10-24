import { resolve } from "node:path";
import process from "node:process";
import { fileURLToPath, URL } from "node:url";

import {
  buildStandaloneExecutable,
  npmPackageVersionOverrideFromEnvironment,
} from "../../../scripts/lib/standalone-executable.mjs";

const packageDirectory = fileURLToPath(new URL("../", import.meta.url));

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
  external: ["@earendil-works/pi-tui", "@maiaos/agent"],
  generatorPath: "apps/cli/scripts/build-executable.mjs",
  legacyArtifacts: ["maia.js", "maia.js.map"],
  packageDirectory,
  packageVersionOverride: npmPackageVersionOverrideFromEnvironment(process.env),
  repositoryRoot: resolve(packageDirectory, "../.."),
});
