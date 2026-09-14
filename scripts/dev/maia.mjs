import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import process from "node:process";

import {
  cliArtifactPath,
  cliNeedsRebuild,
  rebuildCli,
} from "./cli-launcher.mjs";
import {
  isDirectRun,
  repositoryRoot,
  supportsNodeVersion,
} from "./environment.mjs";

if (isDirectRun(import.meta.url)) {
  try {
    if (!supportsNodeVersion(process.versions.node)) {
      throw new Error("Node 24.19.0 is required.");
    }
    const root = repositoryRoot;
    if (cliNeedsRebuild(root)) rebuildCli(root);
    const artifact = cliArtifactPath(root);
    if (!existsSync(artifact)) {
      throw new Error("The Maia CLI artifact is missing after rebuild.");
    }
    const result = spawnSync(
      process.execPath,
      [artifact, ...process.argv.slice(2)],
      {
        cwd: process.cwd(),
        env: process.env,
        stdio: "inherit",
      },
    );
    if (result.error) throw result.error;
    process.exitCode = result.status ?? 1;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`${message}\n`);
    process.exitCode = 1;
  }
}
