import { readdirSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { createConnection } from "node:net";
import { join } from "node:path";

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
import { runVerifier, verifiedRuns } from "./verified-story.mjs";

/**
 * The node-settings story, on a default Node whose setup never ran: `maia
 * setup --config` applies a file by the digest of its plan and refuses a
 * plan whose digest changed, each bad `[node]` setting stops the CLI and
 * the Node itself naming its key and never its value, and a valid one
 * takes effect at start and holds after a restart. The story's verifier
 * then reads the Node and the record of the run (`MAIA_BENCH_EXPECTED`).
 *
 * @typedef {import("./measure-node.mjs").Guarded} Guarded
 * @typedef {import("./measure-node.mjs").RunningNode} RunningNode
 * @typedef {Readonly<{ code: number | null; output: string; timedOut: boolean }>} Exit a command's exit code, everything it printed and whether it still ran at its deadline
 * @typedef {Readonly<{ cli: Exit; key: string; listening: number; node: Exit; ports: number; status: Exit; value: string }>} Refusal one bad setting: what `maia node start`, `maia status` and `maia-node` itself did with it, the count of Node ports the root names, and the count of those that still accepted a connection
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

/** A command's exit code, all it printed and whether it hit its deadline. @param {Readonly<{ code: number | null; stderr: string; stdout: string; timedOut: boolean }>} run @returns {Exit} */
const exitOf = ({ code, stderr, stdout, timedOut }) => ({
  code,
  output: `${stdout}${stderr}`,
  timedOut,
});

/**
 * `maia --json setup --config <file>` with `flags`, and `input` on its
 * standard input when given; resolves with the exit and the JSON body of
 * its standard output, if it printed one.
 * @param {Guarded} fixture @param {Readonly<{ file: string; flags: ReadonlyArray<string>; input?: string }>} run
 */
const setupRun = async (fixture, { file, flags, input }) => {
  const run = await runProgram(
    fixture,
    ["maia", "--json", "setup", "--config", file, ...flags],
    { input },
  );
  /** @type {unknown} */
  const body = run.stdout.trim().startsWith("{")
    ? JSON.parse(run.stdout)
    : undefined;
  return { body, exit: exitOf(run), stdout: run.stdout };
};

/** The digest with its first hex digit changed. @param {string} digest */
const tamper = (digest) =>
  digest.replace(/^sha256:(.)/u, (_, first) =>
    first === "0" ? "sha256:1" : "sha256:0",
  );

/** The count of items a list command names. @param {Guarded} fixture @param {ReadonlyArray<string>} list */
const countOf = async (fixture, list) => {
  const items = at(await cli(fixture, list), ["items"]);
  return Array.isArray(items) ? items.length : -1;
};

/**
 * Pipes the previewed plan back to `--confirm-stdin`, once with one digit
 * of its digest changed, which the CLI must refuse, then unchanged, which
 * must apply it; resolves with the refusal, the accounts and Projects
 * between the two, and the input digest the Node confirmed.
 * @param {Guarded} fixture @param {Readonly<{ digest: string; file: string; stdout: string }>} plan
 */
const confirmByDigest = async (fixture, { digest, file, stdout }) => {
  const flags = ["--confirm-stdin"];
  const changed = stdout.replace(digest, tamper(digest));
  const tampered = await setupRun(fixture, { file, flags, input: changed });
  const afterTamper = {
    connections: await countOf(fixture, ["connection", "list"]),
    projects: await countOf(fixture, ["project", "list"]),
  };
  const applied = await setupRun(fixture, { file, flags, input: stdout });
  if (applied.exit.code !== 0)
    throw new StoryFailure(
      `maia setup --config --confirm-stdin exited ${String(applied.exit.code)}: ${applied.exit.output.slice(-400)}`,
    );
  const confirmed = ["result", "result", "result", "inputDigest"];
  const appliedDigest = at(applied.body, confirmed);
  return { afterTamper, appliedDigest, tampered: tampered.exit };
};

/**
 * Writes the setup file, previews it and confirms its plan by digest
 * (`confirmByDigest`); resolves with what the verifier compares.
 * @param {Guarded} fixture
 */
const setupByDigest = async (fixture) => {
  const file = join(fixture.root, "setup.json");
  const choices = { executors: ["codex-cli"], maxSessions: SLOTS, version: 1 };
  await writeFile(file, JSON.stringify(choices));
  const plan = await setupRun(fixture, { file, flags: ["--dry-run"] });
  const digest = at(plan.body, ["result", "result", "plan", "digest"]);
  if (typeof digest !== "string")
    throw new StoryFailure(
      `maia setup --config --dry-run gave no plan: ${plan.exit.output.slice(-400)}`,
    );
  const confirmed = await confirmByDigest(fixture, {
    digest,
    file,
    stdout: plan.stdout,
  });
  const project = at(plan.body, [
    "result",
    "result",
    "plan",
    "project",
    "name",
  ]);
  const previewed = at(plan.body, ["result", "result", "inputDigest"]);
  return { ...confirmed, digest, previewed, project, slots: SLOTS };
};

/** Whether a loopback port accepts a connection within two seconds. @param {number} port @returns {Promise<boolean>} */
const accepts = (port) =>
  new Promise((resolve) => {
    const socket = createConnection({ host: "127.0.0.1", port });
    const close = (/** @type {boolean} */ open) => {
      socket.destroy();
      resolve(open);
    };
    socket.setTimeout(2000, () => {
      close(false);
    });
    socket.once("connect", () => {
      close(true);
    });
    socket.once("error", () => {
      close(false);
    });
  });

/**
 * The Node ports under the fixture's root: the count the `loopback-port`
 * files name (`known`) and the count of those that accept a connection
 * (`open`). A Node writes the loopback port it serves on to that file,
 * which stays after it stops, and a restarted Node serves on that port
 * again, so the files name every port a Node of this root would listen
 * on. A bare TCP connection cannot tell a Node from another program that
 * took the port after the Node stopped, so such a program fails the run
 * (a false failure, never a false pass).
 * @param {Guarded} fixture
 */
const listening = async (fixture) => {
  const files = readdirSync(fixture.root, {
    recursive: true,
    withFileTypes: true,
  }).filter((entry) => entry.isFile() && entry.name === "loopback-port");
  const ports = await Promise.all(
    files.map(async (entry) =>
      Number(await readFile(join(entry.parentPath, entry.name), "utf8")),
    ),
  );
  const known = ports.filter((port) => Number.isInteger(port) && port > 0);
  const open = await Promise.all(known.map(accepts));
  return { known: known.length, open: open.filter(Boolean).length };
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
 * How long the Node's own program may run with a bad setting: it reads
 * its settings before it serves, so it exits at once, and one that still
 * runs at this deadline accepted the setting.
 */
const NODE_DEADLINE = 20_000;

/**
 * With each bad setting in turn, on a stopped Node: `maia node start` and
 * `maia status`, the Node ports under the root then (`listening`), and
 * the Node's own program as a start runs it, within `NODE_DEADLINE`.
 * @param {Guarded} fixture @param {Readonly<{ base: string; config: string }>} file
 * @returns {Promise<Refusal[]>}
 */
const refusals = (fixture, { base, config }) => {
  const [program = "", ...rest] = fixture.nodeCommand;
  return BAD.reduce(
    async (/** @type {Promise<Refusal[]>} */ previous, [key, value]) => {
      const done = await previous;
      await withSetting(config, base, `${key} = ${value}`);
      const start = await runProgram(fixture, ["maia", "node", "start"]);
      const status = await runProgram(fixture, ["maia", "status"]);
      const { known, open } = await listening(fixture);
      const node = await runProgram(fixture, [program, ...rest, "--desktop"], {
        deadline: NODE_DEADLINE,
      });
      const refusal = {
        cli: exitOf(start),
        key: `node.${key}`,
        listening: open,
        node: exitOf(node),
        ports: known,
        status: exitOf(status),
        value,
      };
      return [...done, refusal];
    },
    Promise.resolve([]),
  );
};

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
  state.node = undefined;
  await stopped(fixture, first);
  state.node = await startDocumented(fixture);
  return started;
};

/**
 * The steps of one run: the default cap and the ports a running Node
 * serves on, setup by digest, the bad settings, then the valid one
 * (`validSetting`). Resolves with the record the verifier reads, keeping
 * the running Node in `state` so a failure can stop it.
 * @param {Guarded} fixture @param {{ node?: RunningNode }} state
 */
const settingsSteps = async (fixture, state) => {
  const config = join(fixture.root, "maia-home", "config.toml");
  const file = { base: await readFile(config, "utf8"), config };
  const running = await startDocumented(fixture);
  state.node = running;
  const defaultCap = await capOf(fixture);
  const { open: listeningUp } = await listening(fixture);
  const setup = await setupByDigest(fixture);
  state.node = undefined;
  await stopped(fixture, running);
  const refused = await refusals(fixture, file);
  const started = await validSetting(fixture, state, file);
  const record = join(fixture.root, "node-settings-run.json");
  const run = { cap: CAP, config, defaultCap, listeningUp, planted: PLANTED };
  await writeFile(record, JSON.stringify({ ...run, refused, setup, started }));
  return record;
};

/**
 * One run on a fresh root whose Node was never set up (`settingsSteps`),
 * then the verifier. The published packages run a default Node, the
 * runtime folder aside; this checkout's build keeps the fixture's
 * settings, which leave the cap at its default. Resolves with the
 * milliseconds from the first start to the verifier's pass.
 * @param {import("./measure.mjs").Options["product"]} product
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

/** The node-settings KPI: `runs` runs, each on its own fresh root (`settingsOnce`). */
export const nodeSettings = verifiedRuns(
  {
    note: "each run is a fresh root whose Node was never set up; maia setup --config applies a file by its plan's digest after a changed digest is refused; three bad [node] settings each stop maia node start, maia status and maia-node itself; a valid cap holds through a start and a restart; the clock runs from the first maia node start to the verifier's pass",
    series: "settings",
    story: STORY,
  },
  settingsOnce,
);
