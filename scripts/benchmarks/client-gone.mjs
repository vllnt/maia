import { spawn } from "node:child_process";
import { once } from "node:events";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { wholeHistory } from "./history-pages.mjs";
import { load1, seriesOf } from "./kpi-result.mjs";
import { cli, readyNode, recordTime, tearDown } from "./measure-node.mjs";
import {
  answeredSession,
  heldBefore,
  pick,
  productOf,
  repeat,
  STAND_IN,
} from "./measure-steps.mjs";
import { at, cliCommand, storyStep } from "./onboarding-drive.mjs";
import { runVerifier } from "./verified-story.mjs";

/**
 * The client-gone story's measure: a turn finishes on the Node after the
 * client that sent it left.
 *
 * @typedef {import("./measure.mjs").Options} Options
 * @typedef {import("./measure.mjs").Measured} Measured
 * @typedef {import("./measure-node.mjs").Guarded} Guarded
 */

/**
 * `maia session turn send --wait` with `input`, as a person's client runs
 * it: it sends the turn and waits for it.
 * @param {Guarded} fixture @param {string} session @param {string} input
 */
const waitingClient = (fixture, session, input) => {
  const client = spawn(
    ...cliCommand(fixture, [
      "session",
      "turn",
      "send",
      "--session",
      session,
      "--prompt-stdin",
      "--wait",
    ]),
    { cwd: fixture.repository, env: fixture.environment, stdio: "pipe" },
  );
  client.stdin.end(input);
  return client;
};

/**
 * A client a person closes in the middle of its turn: `maia session turn
 * send --wait` sends the stand-in's 20-second `Wait:` turn and waits for
 * it. Once the Session's stream shows a record of a turn its transcript
 * did not hold, the client gets SIGINT, as Ctrl-C sends it. Resolves with
 * that turn's ID, how the client ended and the turn's state right after.
 * @param {Guarded} fixture @param {string} session @param {string} input
 */
const leftClient = async (fixture, session, input) => {
  const said =
    await /** @type {Promise<ReadonlyArray<Record<string, unknown>>>} */ (
      wholeHistory(session, (arguments_) => cli(fixture, [...arguments_]))
    );
  const known = new Set(said.map(({ turnId }) => turnId));
  const client = waitingClient(fixture, session, input);
  const ended = once(client, "close");
  /** @type {{ turn?: unknown }} */
  const seen = {};
  await storyStep(
    "the client's turn starting",
    recordTime(fixture, session, (record) => {
      seen.turn = at(record, ["turnId"]);
      return typeof seen.turn === "string" && !known.has(seen.turn);
    }),
  );
  client.kill("SIGINT");
  const [code, signal] = await ended;
  const turn = String(seen.turn);
  const shown = await cli(fixture, ["session", "turn", "show", turn]);
  return {
    client: { code, signal, state: at(shown, ["turn", "state"]) },
    turn,
  };
};

/** The most reads, a second apart, that wait for a left turn to end: the stand-in's 20-second turn and a margin. */
const ALONE_READS = 60;

/**
 * Waits for the Node to end a turn its client left, with no client
 * attached: a second's pause, then one `session turn show`, until the
 * turn no longer runs or `reads` run out. Resolves with the state the
 * last read saw.
 * @param {Guarded} fixture @param {string} turn @param {number} [reads] @returns {Promise<unknown>}
 */
const endedAlone = async (fixture, turn, reads = ALONE_READS) => {
  await sleep(1000);
  const state = at(await cli(fixture, ["session", "turn", "show", turn]), [
    "turn",
    "state",
  ]);
  return state === "running" && reads > 1
    ? endedAlone(fixture, turn, reads - 1)
    : state;
};

/**
 * What a later client reads of a turn its first client left: `session turn
 * wait` until the turn ends, then the turn's answer.
 * @param {Guarded} fixture @param {string} turn
 */
const laterClient = async (fixture, turn) => {
  const waited = await cli(fixture, ["session", "turn", "wait", turn]);
  const shown = await cli(fixture, [
    "session",
    "turn",
    "show",
    turn,
    "--include-content",
  ]);
  return {
    answer: at(shown, ["turn", "responseText"]),
    state: at(waited, ["turns", "0", "state"]),
  };
};

/**
 * One run of `client-gone`: in one of two answered Sessions, what the Node
 * holds (`heldBefore`) and its PID, then a client that leaves its turn
 * (`leftClient`), the wait with no client attached (`endedAlone`) and a
 * later client's read (`laterClient`). Resolves with
 * the run's record and its time, from the read before the send to the
 * later client's answer.
 * @param {Guarded} fixture @param {readonly [string, string]} pair @param {number} index
 */
const clientGoneOnce = async (fixture, pair, index) => {
  const session = index % 2 === 0 ? pair[0] : pair[1];
  const input = `Wait: keep working with no client, run ${String(index + 1)}.`;
  const started = Date.now();
  const before = await heldBefore(fixture);
  const nodePid = at(await cli(fixture, ["status"]), ["pid"]);
  const { client, turn } = await leftClient(fixture, session, input);
  const alone = await endedAlone(fixture, turn);
  const later = await storyStep(
    "a later client reading the turn",
    laterClient(fixture, turn),
  );
  return {
    record: { alone, before, client, input, later, nodePid, session, turn },
    wall: Date.now() - started,
  };
};

const CLIENT_GONE_NOTE =
  "a client sends a 20-second turn with --wait and gets SIGINT once the turn starts; with no client attached, a read each second waits until the Node ends the turn; then a later client waits for it and reads its answer; two Sessions take turns";

/**
 * KPI: a turn finishes on the Node after its client left (`clientGoneOnce`),
 * then the story's verifier reads the runs' records. The clock runs from
 * the read before the send to the later client's answer.
 * @param {Options} options @returns {Promise<Measured>}
 */
export const clientGone = async ({ product, runs }) => {
  const ready = await readyNode({ ...productOf(product), warm: true });
  const loads = /** @type {number[]} */ ([]);
  try {
    const pair = /** @type {const} */ ([
      await answeredSession(ready),
      await answeredSession(ready),
    ]);
    const samples = await repeat(runs, (index) => {
      loads.push(load1());
      return clientGoneOnce(ready.fixture, pair, index);
    });
    const record = join(ready.fixture.root, "client-gone-run.json");
    await writeFile(record, JSON.stringify({ runs: pick(samples, "record") }));
    await runVerifier(ready.fixture, "client-gone", {
      ["MAIA_BENCH_EXPECTED"]: record,
    });
    return {
      executor: STAND_IN,
      loads,
      notes: [...ready.notes, CLIENT_GONE_NOTE],
      series: [seriesOf("client-gone", "ms", pick(samples, "wall"))],
      settings: ready.settings,
    };
  } finally {
    await tearDown(ready.fixture, ready.node);
  }
};
