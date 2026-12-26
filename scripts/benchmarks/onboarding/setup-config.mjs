import {
  cli,
  configure,
  forget,
  HOST_AUTHORITY,
  LOAD_LIMIT_OFF,
  runProgram,
  sandboxFixture,
  signalNode,
  tearDown,
  TEST_MODE,
} from "../harness/measure-node.mjs";
import { runVerifier } from "../harness/verified-story.mjs";

import { at } from "./drive.mjs";

/**
 * What the setup.config stories (`node-settings`, `setup-file`) share: a
 * fresh root whose Node was never set up, `maia setup --config <file>` run
 * through the fixture's CLI, the accounts and Projects the Node holds, and
 * the Node stopped as a restart stops it.
 *
 * @typedef {import("../harness/measure-node.mjs").Guarded} Guarded
 * @typedef {import("../harness/measure-node.mjs").RunningNode} RunningNode
 * @typedef {Readonly<{ code: number | null; output: string; timedOut: boolean }>} Exit a command's exit code, everything it printed and whether it still ran at its deadline
 * @typedef {Readonly<{ code: number | null; stderr: string; stdout: string; timedOut: boolean }>} Printed what a program printed, as `runProgram` resolves it
 * @typedef {Readonly<{ cwd?: string; file: string; flags: ReadonlyArray<string>; input?: string; json?: boolean; node?: string }>} SetupCall one setup's file and options; the folder it runs in when not the repository, its standard input, `json: false` for the text a person reads, and the paired Node it names
 * @typedef {Readonly<{ body: unknown; exit: Exit; stderr: string; stdout: string; stream: "stderr" | "stdout" | undefined }>} SetupResult the JSON body a setup printed, the stream that held it, its exit and both streams
 * @typedef {Readonly<{ record: string; settings?: ReadonlyArray<string> }>} Steps where a run wrote the record its verifier reads, and any setting beyond a user's default the steps used
 */

/** A plainly fake value, made of fixed words. */
export const PLANTED = ["fake", "planted", "value"].join("-");
/** The Session slots a setup file asks for; an account gets 2 by default. */
export const SLOTS = 3;

/** A command's exit code, all it printed and whether it hit its deadline. @param {Printed} run @returns {Exit} */
export const exitOf = ({ code, stderr, stdout, timedOut }) => ({
  code,
  output: `${stdout}${stderr}`,
  timedOut,
});

/**
 * `maia [--node <name>] [--json] setup --config <file>` with `flags`, from
 * the fixture's repository or `cwd`, and `input` on its standard input
 * when given. Resolves with the JSON body it printed, from its standard
 * output or else its standard error, the stream that held it, the exit
 * (`exitOf`) and both streams.
 * @param {Guarded} fixture @param {SetupCall} call @returns {Promise<SetupResult>}
 */
export const setupRun = async (
  fixture,
  { cwd, file, flags, input, json = true, node },
) => {
  const paired = node === undefined ? [] : ["--node", node];
  const run = await runProgram(
    cwd === undefined ? fixture : { ...fixture, repository: cwd },
    [
      "maia",
      ...paired,
      ...(json ? ["--json"] : []),
      "setup",
      "--config",
      file,
      ...flags,
    ],
    { input },
  );
  const stream = /** @type {const} */ (["stdout", "stderr"]).find((name) =>
    run[name].trim().startsWith("{"),
  );
  /** @type {unknown} */
  const body = stream === undefined ? undefined : JSON.parse(run[stream]);
  return {
    body,
    exit: exitOf(run),
    stderr: run.stderr,
    stdout: run.stdout,
    stream,
  };
};

/** The count of items a list command names. @param {Guarded} fixture @param {ReadonlyArray<string>} list */
export const countOf = async (fixture, list) => {
  const items = at(await cli(fixture, list), ["items"]);
  return Array.isArray(items) ? items.length : -1;
};

/** The accounts and Projects the Node holds. @param {Guarded} fixture */
export const created = async (fixture) => ({
  connections: await countOf(fixture, ["connection", "list"]),
  projects: await countOf(fixture, ["project", "list"]),
});

/**
 * Stops the Node with SIGTERM and forgets it.
 * @param {Guarded} fixture @param {RunningNode} node
 */
export const stopped = async (fixture, node) => {
  await signalNode(node, "SIGTERM");
  forget(fixture, node.pid);
};

/**
 * One run of a setup story on a fresh root whose Node was never set up:
 * `steps`, then the story's verifier on the record they wrote. The
 * published packages run a default Node, the runtime folder aside; this
 * checkout's build keeps the fixture's settings. Resolves with the
 * milliseconds from the first step to the verifier's pass and every
 * setting beyond a user's default, the steps' own included.
 * @param {string} story @param {import("../measure.mjs").Options["product"]} product
 * @param {(fixture: Guarded, state: { node?: RunningNode }) => Promise<Steps>} steps keeps the running Node in `state`, so a failure can stop it
 * @returns {Promise<{ ms: number; settings: ReadonlyArray<string> }>}
 */
export const onFreshRoot = async (story, product, steps) => {
  const fixture = await sandboxFixture(product);
  /** @type {{ node?: RunningNode }} */
  const state = {};
  try {
    const settings =
      product === undefined
        ? [LOAD_LIMIT_OFF, HOST_AUTHORITY, TEST_MODE]
        : await configure(fixture, true, {
            hostAuthority: false,
            loadLimitOff: false,
            wide: false,
          });
    const began = Date.now();
    const done = await steps(fixture, state);
    await runVerifier(fixture, story, { ["MAIA_BENCH_EXPECTED"]: done.record });
    return {
      ms: Date.now() - began,
      settings: [...new Set([...settings, ...(done.settings ?? [])])],
    };
  } finally {
    await tearDown(fixture, state.node);
  }
};
