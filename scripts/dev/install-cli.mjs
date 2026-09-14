import console from "node:console";
import process from "node:process";

import { installDevelopmentCli } from "./cli-launcher.mjs";
import { isDirectRun, repositoryRoot } from "./environment.mjs";

if (isDirectRun(import.meta.url)) {
  try {
    const binPath = installDevelopmentCli({ root: repositoryRoot });
    console.info(`Installed Maia CLI at ${binPath}`);
    console.info(
      "Open a new shell if 'maia' still resolves to another binary.",
    );
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
