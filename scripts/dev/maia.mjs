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
import { ensureIsolation, isolatedCliEnvironment } from "./isolation.mjs";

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
 * knows that checkout's layout; the variable pins it so it runs itself. That
 * launcher also owns the checkout's isolation: one older than first-use
 * isolation cannot read a record this would write, and keeps its own behavior
 * until a rebase brings it this one.
 * @param {string} root
 */
const delegate = (root) =>
  run([cliLauncherPath(root), ...process.argv.slice(2)], {
    ...process.env,
    [DEVELOPMENT_ROOT_VARIABLE]: root,
  });

/**
 * A linked worktree's isolation (see isolation.mjs), which this writes when
 * the worktree has none, gives the CLI that worktree's MAIA_HOME and dev Node
 * profile; the main checkout keeps the user's.
 */
const runOwnCli = () => {
  if (cliNeedsRebuild(repositoryRoot)) rebuildCli(repositoryRoot);
  const artifact = cliArtifactPath(repositoryRoot);
  if (!existsSync(artifact)) {
    throw new Error("The Maia CLI artifact is missing after rebuild.");
  }
  return run(
    [artifact, ...process.argv.slice(2)],
    isolatedCliEnvironment(ensureIsolation(repositoryRoot), process.env),
  );
};

if (isDirectRun(import.meta.url)) {
  try {
    if (!supportsNodeVersion(process.versions.node)) {
      throw new Error("Node 24.22.1 is required.");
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
