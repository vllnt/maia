import { resolve } from "node:path";
import process from "node:process";
import { fileURLToPath, URL } from "node:url";

import {
  buildStandaloneExecutable,
  npmPackageVersionOverrideFromEnvironment,
} from "../../../scripts/lib/standalone-executable.mjs";

const packageDirectory = fileURLToPath(new URL("../", import.meta.url));

await buildStandaloneExecutable({
  artifactName: "maia",
  compressPayload: true,
  displayName: "Maia CLI",
  embeddedNodeVersionIdentifier: "MAIA_CLI_NODE_VERSION",
  embeddedVersionIdentifier: "MAIA_CLI_VERSION",
  entryPoint: "src/bin/maia.ts",
  external: ["@maiaos/agent"],
  generatorPath: "apps/cli/scripts/build-executable.mjs",
  legacyArtifacts: ["maia.js", "maia.js.map"],
  packageDirectory,
  packageVersionOverride: npmPackageVersionOverrideFromEnvironment(process.env),
  repositoryRoot: resolve(packageDirectory, "../.."),
});
