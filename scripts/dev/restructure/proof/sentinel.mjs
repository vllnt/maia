import console from "node:console";
import { globSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";

import { runCommand } from "../../../lib/process.mjs";
import { isDirectRun, repositoryRoot } from "../../environment.mjs";

/**
 * The test discovery sentinel: proof that each test runner a move touches
 * still finds a test in a scope's nested `test/` folder. For each runner it
 * runs the sentinel test the way the workspace's test script finds it, and
 * checks the runner reported the sentinel by name. It then plants the failing
 * twin (`MAIA_SENTINEL_PLANT=1`) and checks the run fails. Run it before and
 * after a move: a runner that skips the folder in silence fails it.
 *
 *   node scripts/dev/restructure/proof/sentinel.mjs
 */

const passing = "maia restructure sentinel runs from a nested test folder";
const planted = "maia restructure sentinel fails when planted";

/**
 * @typedef {Readonly<{ arguments: ReadonlyArray<string>; command: string }>} Invocation
 * @typedef {Readonly<{
 *   build?: Invocation;
 *   buildOutput?: string;
 *   discovered: (workspace: string) => boolean;
 *   name: string;
 *   run: Invocation;
 *   workspace: string;
 * }>} Runner
 */

/**
 * Whether a package's `test` script glob matches a compiled test file.
 * @param {string} workspace @param {string} file
 */
const matchedByTestScript = (workspace, file) => {
  const manifest = /** @type {{ scripts?: { test?: string } }} */ (
    JSON.parse(readFileSync(join(workspace, "package.json"), "utf8"))
  );
  const pattern = /"([^"]*\*[^"]*)"/u.exec(manifest.scripts?.test ?? "")?.[1];
  return (
    pattern !== undefined &&
    globSync(pattern, { cwd: workspace }).includes(file)
  );
};

const compiledSentinel = ".test-dist/testing/test/index.test.js";

/** @type {ReadonlyArray<Runner>} */
const runners = [
  {
    // `vitest run <filter>` runs the files its include pattern finds whose
    // path holds the filter, so a finding proves discovery.
    discovered: () => true,
    name: "Vitest",
    run: {
      arguments: [
        "exec",
        "vitest",
        "run",
        "--reporter=verbose",
        "src/testing/test/",
      ],
      command: "pnpm",
    },
    workspace: "services/node",
  },
  {
    build: {
      arguments: ["exec", "tsc", "--project", "tsconfig.test.json"],
      command: "pnpm",
    },
    // Cleared before each build, as the package's test script does, so a
    // stale compiled sentinel cannot stand in for one the build now misses.
    buildOutput: ".test-dist",
    discovered: (workspace) => matchedByTestScript(workspace, compiledSentinel),
    name: "node --test",
    run: {
      arguments: [
        "--import",
        "../../scripts/lib/test-environment.mjs",
        "--test",
        "--test-reporter=spec",
        compiledSentinel,
      ],
      command: "node",
    },
    workspace: "packages/client-core",
  },
];

/**
 * Runs one invocation in a workspace.
 * @param {Invocation} invocation @param {string} cwd @param {boolean} plant
 */
const invoke = ({ arguments: commandArguments, command }, cwd, plant) => {
  const result = runCommand({
    arguments: [...commandArguments],
    command,
    cwd,
    environment: { ["MAIA_SENTINEL_PLANT"]: plant ? "1" : "0" },
  });
  return { output: result.stdout + result.stderr, status: result.status };
};

/**
 * Every reason one runner fails the sentinel.
 * @param {Runner} runner @param {string} root
 * @returns {ReadonlyArray<string>}
 */
export const sentinelProblems = (runner, root) => {
  const cwd = join(root, runner.workspace);
  if (runner.buildOutput !== undefined)
    rmSync(join(cwd, runner.buildOutput), { force: true, recursive: true });
  const built =
    runner.build === undefined ? undefined : invoke(runner.build, cwd, false);
  if (built !== undefined && built.status !== 0)
    return [`${runner.name}: the test build failed\n${built.output}`];
  if (!runner.discovered(cwd))
    return [`${runner.name}: the test script's glob misses the sentinel`];
  const plain = invoke(runner.run, cwd, false);
  const failing = invoke(runner.run, cwd, true);
  return [
    ...(plain.status === 0 && plain.output.includes(passing)
      ? []
      : [`${runner.name}: the sentinel did not run and pass\n${plain.output}`]),
    ...(failing.status !== 0 && failing.output.includes(planted)
      ? []
      : [
          `${runner.name}: the planted failure did not fail the run\n${failing.output}`,
        ]),
  ];
};

if (isDirectRun(import.meta.url)) {
  const problems = runners.flatMap((runner) =>
    sentinelProblems(runner, repositoryRoot),
  );
  problems.forEach((problem) => {
    console.error(problem);
  });
  if (problems.length > 0) process.exitCode = 1;
  else
    console.info(
      `The sentinel ran and its planted twin failed under ${runners.map(({ name }) => name).join(" and ")}.`,
    );
}
