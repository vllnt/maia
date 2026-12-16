import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { load1, seriesOf } from "./kpi-result.mjs";
import {
  cli,
  configure,
  forget,
  HOST_AUTHORITY,
  LOAD_LIMIT_OFF,
  runProgram,
  sandboxFixture,
  signalNode,
  startDocumented,
  tearDown,
  TEST_MODE,
} from "./measure-node.mjs";
import { at, StoryFailure } from "./onboarding-drive.mjs";
import { runVerifier, verifying } from "./verified-story.mjs";

/**
 * The node-settings story, on a default Node whose setup never ran: `maia
 * setup --config` applies a file by the digest of its plan and refuses a
 * plan whose digest changed, each bad `[node]` setting stops the Node
 * naming its key and never its value, and a valid one takes effect at
 * start and holds after a restart. The story's verifier then reads the
 * Node and the record of the run (`MAIA_BENCH_EXPECTED`).
 *
 * @typedef {import("./measure.mjs").Options} Options
 * @typedef {import("./measure.mjs").Measured} Measured
 * @typedef {import("./measure-node.mjs").Guarded} Guarded
 * @typedef {import("./measure-node.mjs").RunningNode} RunningNode
 * @typedef {Readonly<{ code: number | null; key: string; output: string; status: number | null; value: string }>} Refusal what a start with one bad setting printed, and the status after it
 */

const STORY = "node-settings";
/** A plainly fake value, made of fixed words. */
const PLANTED = ["fake", "planted", "value"].join("-");
/** The `[node]` cap the story sets; a default Node allows 8. */
const CAP = 5;
/** The Session slots the setup file asks for; an account gets 2 by default. */
const SLOTS = 3;
/** Each bad setting: the key the error must name, its value as written. */
const BAD = /** @type {const} */ ([
  ["max_active_sessions", JSON.stringify(PLANTED)],
  ["max_active_sessions", "6400"],
  ["fake_unknown_key", JSON.stringify(PLANTED)],
]);

/**
 * Writes `config.toml` as `base` with `line` first in its `[node]` table.
 * @param {string} config @param {string} base @param {string} line
 */
const withSetting = (config, base, line) =>
  writeFile(
    config,
    base.includes("[node]\n")
      ? base.replace("[node]\n", `[node]\n${line}\n`)
      : `[node]\n${line}\n${base}`,
  );

/**
 * `maia --json setup --config <file>` with `flags`, and `input` on its
 * standard input when given.
 * @param {Guarded} fixture @param {Readonly<{ file: string; flags: ReadonlyArray<string>; input?: string }>} run
 */
const setupRun = (fixture, { file, flags, input }) =>
  runProgram(
    fixture,
    ["maia", "--json", "setup", "--config", file, ...flags],
    input,
  );

/**
 * The plan `--dry-run` printed, as text to pipe back, and its digest; a
 * failed preview fails the story.
 * @param {Guarded} fixture @param {string} file
 */
const preview = async (fixture, file) => {
  const { code, output } = await setupRun(fixture, {
    file,
    flags: ["--dry-run"],
  });
  /** @type {unknown} */
  const body = code === 0 ? JSON.parse(output) : undefined;
  const plan = at(body, ["result", "result", "plan"]);
  const digest = at(plan, ["digest"]);
  if (typeof digest !== "string")
    throw new StoryFailure(
      `maia setup --config --dry-run exited ${String(code)} without a plan: ${output.slice(-400)}`,
    );
  return { digest, output, project: String(at(plan, ["project", "name"])) };
};

/** The digest with its first hex digit changed. @param {string} digest */
const tamper = (digest) =>
  digest.replace(/^sha256:(.)/u, (_, first) =>
    first === "0" ? "sha256:1" : "sha256:0",
  );

/**
 * Writes the setup file: the stand-in's CLI, with `SLOTS` Session slots.
 * @param {Guarded} fixture
 */
const setupFile = async (fixture) => {
  const file = join(fixture.root, "setup.json");
  await writeFile(
    file,
    JSON.stringify({
      executors: ["codex-cli"],
      maxSessions: SLOTS,
      version: 1,
    }),
  );
  return file;
};

/**
 * Pipes a plan with another digest, which the CLI must refuse, then
 * applies the setup file by its plan's digest; resolves with what the
 * verifier compares.
 * @param {Guarded} fixture
 */
const setupByDigest = async (fixture) => {
  const file = await setupFile(fixture);
  const plan = await preview(fixture, file);
  const flags = ["--confirm-stdin"];
  const changed = plan.output.replace(plan.digest, tamper(plan.digest));
  const tampered = await setupRun(fixture, { file, flags, input: changed });
  const afterTamper = at(await cli(fixture, ["connection", "list"]), ["items"]);
  const applied = await setupRun(fixture, { file, flags, input: plan.output });
  if (applied.code !== 0)
    throw new StoryFailure(
      `maia setup --config --confirm-stdin exited ${String(applied.code)}: ${applied.output.slice(-400)}`,
    );
  return {
    afterTamper: Array.isArray(afterTamper) ? afterTamper.length : -1,
    digest: plan.digest,
    project: plan.project,
    slots: SLOTS,
    tampered: { code: tampered.code, output: tampered.output },
  };
};

/**
 * Stops the Node with SIGTERM and forgets it.
 * @param {Guarded} fixture @param {RunningNode} node
 */
const stopped = async (fixture, node) => {
  await signalNode(node, "SIGTERM");
  forget(fixture, node.pid);
};

/**
 * Starts the stopped Node once with each bad setting; resolves with what
 * each start and `maia status` after it printed.
 * @param {Guarded} fixture @param {string} config @param {string} base
 * @returns {Promise<Refusal[]>}
 */
const refusals = (fixture, config, base) =>
  BAD.reduce(
    async (/** @type {Promise<Refusal[]>} */ previous, [key, value]) => {
      const done = await previous;
      await withSetting(config, base, `${key} = ${value}`);
      const start = await runProgram(fixture, ["maia", "node", "start"]);
      const status = await runProgram(fixture, ["maia", "status"]);
      return [
        ...done,
        { ...start, key: `node.${key}`, status: status.code, value },
      ];
    },
    Promise.resolve([]),
  );

/** The Node's active-Session cap, from `maia node status`. @param {Guarded} fixture */
const capOf = async (fixture) =>
  at(await cli(fixture, ["node", "status"]), [
    "admissionCaps",
    "maximumActiveSessions",
  ]);

/**
 * Sets the valid cap, starts the Node and reads the cap it took, then
 * restarts it; resolves with the cap read before the restart, keeping the
 * running Node in `state` so a failure can stop it.
 * @param {Guarded} fixture @param {{ node?: RunningNode }} state
 * @param {Readonly<{ base: string; config: string }>} file
 */
const validSetting = async (fixture, state, { base, config }) => {
  await withSetting(config, base, `max_active_sessions = ${String(CAP)}`);
  const first = await startDocumented(fixture);
  state.node = first;
  const started = await capOf(fixture);
  await stopped(fixture, first);
  state.node = await startDocumented(fixture);
  return started;
};

/**
 * The steps of one run: the default cap, setup by digest, the bad
 * settings, then the valid one (`validSetting`). Resolves with the record
 * the verifier reads, keeping the running Node in `state` so a failure can
 * stop it.
 * @param {Guarded} fixture @param {{ node?: RunningNode }} state
 */
const settingsSteps = async (fixture, state) => {
  const config = join(fixture.root, "maia-home", "config.toml");
  const base = await readFile(config, "utf8");
  const running = await startDocumented(fixture);
  state.node = running;
  const defaultCap = await capOf(fixture);
  const setup = await setupByDigest(fixture);
  state.node = undefined;
  await stopped(fixture, running);
  const refused = await refusals(fixture, config, base);
  const started = await validSetting(fixture, state, { base, config });
  const record = join(fixture.root, "node-settings-run.json");
  const run = { cap: CAP, config, defaultCap, planted: PLANTED, refused };
  await writeFile(record, JSON.stringify({ ...run, setup, started }));
  return record;
};

/**
 * One run on a fresh root whose Node was never set up (`settingsSteps`),
 * then the verifier. The published packages run a default Node, the
 * runtime folder aside; this checkout's build keeps the fixture's
 * settings, which leave the cap at its default. Resolves with the milliseconds from the first start
 * to the verifier's pass.
 * @param {Options["product"]} product
 * @returns {Promise<{ ms: number; settings: ReadonlyArray<string> }>}
 */
const settingsOnce = async (product) => {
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
    const record = await settingsSteps(fixture, state);
    await runVerifier(fixture, STORY, { ["MAIA_BENCH_EXPECTED"]: record });
    return { ms: Date.now() - began, settings };
  } finally {
    await tearDown(fixture, state.node);
  }
};

/**
 * The node-settings KPI: `runs` runs, each on its own fresh root
 * (`settingsOnce`), with the stand-in as the host's signed-in agent.
 */
export const nodeSettings = verifying(
  STORY,
  async (/** @type {Options} */ { product, runs }) => {
    const loads = /** @type {number[]} */ ([]);
    const samples = await Array.from({ length: runs }).reduce(
      (
        /** @type {Promise<Array<{ ms: number; settings: ReadonlyArray<string> }>>} */ previous,
      ) =>
        previous.then(async (done) => {
          loads.push(load1());
          return [...done, await settingsOnce(product)];
        }),
      Promise.resolve([]),
    );
    return {
      executor: "codex-cli (stand-in agent)",
      loads,
      notes: [
        "each run is a fresh root whose Node was never set up; maia setup --config applies a file by its plan's digest after a changed digest is refused, three bad [node] settings each stop a start, and a valid cap holds through a start and a restart",
        "the clock runs from the first maia node start to the verifier's pass",
      ],
      series: [
        seriesOf(
          "settings",
          "ms",
          samples.map(({ ms }) => ms),
        ),
      ],
      settings: [...new Set(samples.flatMap(({ settings }) => settings))],
    };
  },
);
