import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import process from "node:process";

import {
  cliArtifactPath,
  cliLauncherPath,
  cliNeedsRebuild,
  DEVELOPMENT_ROOT_VARIABLE,
  rebuildCli,
  resolveDevelopmentRoot,
} from "./cli-launcher.mjs";
import {
  isDirectRun,
  repositoryRoot,
  supportsNodeVersion,
} from "./environment.mjs";
import {
  ensureMaiaHome,
  isolatedEnvironment,
  readIsolation,
  withDevelopmentProfile,
} from "./isolation.mjs";

/** @param {ReadonlyArray<string>} arguments_ @param {NodeJS.ProcessEnv} environment */
const run = (arguments_, environment) => {
  const result = spawnSync(process.execPath, arguments_, {
    cwd: process.cwd(),
    env: environment,
    stdio: "inherit",
  });
  if (result.error) throw result.error;
  return result.status ?? 1;
};

/**
 * Another checkout builds and runs its own CLI through its own launcher, which
 * knows that checkout's layout; the variable pins it so it runs itself.
 * @param {string} root
 */
const delegate = (root) =>
  run([cliLauncherPath(root), ...process.argv.slice(2)], {
    ...process.env,
    [DEVELOPMENT_ROOT_VARIABLE]: root,
  });

/**
 * A dev worktree's isolation (see isolation.mjs) gives the CLI that
 * worktree's MAIA_HOME and dev Node profile.
 */
const runOwnCli = () => {
  if (cliNeedsRebuild(repositoryRoot)) rebuildCli(repositoryRoot);
  const artifact = cliArtifactPath(repositoryRoot);
  if (!existsSync(artifact)) {
    throw new Error("The Maia CLI artifact is missing after rebuild.");
  }
  const recorded = readIsolation(repositoryRoot);
  const isolation =
    recorded === undefined ? undefined : ensureMaiaHome(recorded);
  const arguments_ = process.argv.slice(2);
  return run(
    [
      artifact,
      ...(isolation === undefined
        ? arguments_
        : withDevelopmentProfile(arguments_, isolation.profile)),
    ],
    isolatedEnvironment(isolation, process.env),
  );
};

if (isDirectRun(import.meta.url)) {
  try {
    if (!supportsNodeVersion(process.versions.node)) {
      throw new Error("Node 24.19.0 is required.");
    }
    const root = resolveDevelopmentRoot({
      cwd: process.cwd(),
      environment: process.env,
      installedRoot: repositoryRoot,
    });
    process.exitCode = root === repositoryRoot ? runOwnCli() : delegate(root);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`${message}\n`);
    process.exitCode = 1;
  }
}
