import { spawnSync } from "node:child_process";
import console from "node:console";
import process from "node:process";

import { isDirectRun, repositoryRoot } from "../../dev/environment.mjs";

/**
 * The native programs: each folder is its own install root, outside the
 * repository's workspace, on Effect 4.0.0, the one release whose default
 * build scriptc 0.5.2 compiles to a standalone executable (owner decision,
 * 11 Dec 2026). The root workspace's `packages` excludes each one, and
 * Dependabot keeps their Effect at 4.0.0 in an entry of their own
 * (docs/contributing/development.mdx#native-programs).
 */
export const nativeProgramRoots = [
  "services/host-prototype",
  "services/model-proxy-prototype",
];

/**
 * What `pnpm native:programs` runs in each root, in order: the frozen install
 * from the root's own lockfile, then its lint, typecheck and tests.
 * @param {string} root
 * @returns {ReadonlyArray<ReadonlyArray<string>>}
 */
export const nativeProgramSteps = (root) => [
  ["--dir", root, "install", "--frozen-lockfile"],
  ["--dir", root, "run", "lint"],
  ["--dir", root, "run", "typecheck"],
  ["--dir", root, "run", "test"],
];

/**
 * Runs one step from the repository root; says which program and step failed.
 * @param {string} program @param {ReadonlyArray<string>} step
 * @returns {boolean}
 */
const runStep = (program, step) => {
  console.log(`native:programs: pnpm ${step.join(" ")}`);
  const { status } = spawnSync("pnpm", [...step], {
    cwd: repositoryRoot,
    env: process.env,
    stdio: "inherit",
  });
  if (status === 0) return true;
  console.error(
    `native:programs: ${program} failed at pnpm ${step.slice(2).join(" ")}`,
  );
  return false;
};

if (isDirectRun(import.meta.url)) {
  const passed = nativeProgramRoots.every((program) =>
    nativeProgramSteps(program).every((step) => runStep(program, step)),
  );
  process.exitCode = passed ? 0 : 1;
}
