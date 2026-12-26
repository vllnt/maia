import { Buffer } from "node:buffer";
import { spawn } from "node:child_process";
import { copyFile, readdir, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";
import process from "node:process";
import { setTimeout as sleep } from "node:timers/promises";

import {
  answerOf,
  cli,
  createSession,
  forget,
  messageOf,
  readyNode,
  recordTime,
  sendTurn,
  sessionFailure,
  startDocumented,
  tearDown,
  textAt,
} from "../harness/measure-node.mjs";
import { recordVerifierRun, unpassed } from "../harness/verified-story.mjs";
import {
  at,
  REPOSITORY_ROOT,
  stopNode,
  StoryFailure,
  storyStep,
  withinTime,
} from "../onboarding/drive.mjs";
import { load1, seriesOf } from "../runs/kpi-result.mjs";

/**
 * The self-hosting stories (plat.selfhost), each on two fresh roots with
 * the stand-in as each profile's signed-in agent: a snapshot restored on
 * another profile (`backup-and-restore`, and `restore-source-stopped` with
 * the source Node stopped first), and a Session driven on a paired Node
 * (`remote-node`). A refused step or a verifier that finds a broken promise
 * fails the story.
 *
 * @typedef {import("../measure.mjs").Options} Options
 * @typedef {import("../measure.mjs").Measured} Measured
 * @typedef {import("../harness/measure-node.mjs").Guarded} Guarded
 * @typedef {import("../harness/measure-node.mjs").Product} Product
 * @typedef {import("../harness/measure-node.mjs").Ready} Ready
 * @typedef {import("../harness/measure-node.mjs").RunningNode} RunningNode
 * @typedef {Readonly<{ ms: number; settings: ReadonlyArray<string> }>} Sample one run's time and the settings its Nodes needed
 */

const STAND_IN = "codex-cli (stand-in agent)";
const KUMQUAT = "Reply with the single word kumquat.";

/** The options of `readyNode` for an installed build. @param {Product | undefined} product */
const productOf = (product) => (product === undefined ? {} : { product });

/**
 * A step whose refusal fails the story, in the step's own words.
 * @param {Guarded} fixture @param {ReadonlyArray<string>} arguments_ @param {string} [input]
 */
const judgedCli = (fixture, arguments_, input) =>
  cli(fixture, arguments_, input).catch((/** @type {unknown} */ error) => {
    throw new StoryFailure(messageOf(error));
  });

/**
 * `runs` runs in order, each with the host's load before it.
 * @param {number} runs @param {() => Promise<Sample>} once
 */
const runsOf = async (runs, once) => {
  const loads = /** @type {number[]} */ ([]);
  const samples = await Array.from({ length: runs }).reduce(
    (/** @type {Promise<Sample[]>} */ previous) =>
      previous.then(async (done) => {
        loads.push(load1());
        return [...done, await once()];
      }),
    Promise.resolve(/** @type {Sample[]} */ ([])),
  );
  return {
    loads,
    ms: samples.map(({ ms }) => ms),
    settings: [...new Set(samples.flatMap(({ settings }) => settings))],
  };
};

const VERIFIERS = join(REPOSITORY_ROOT, "scripts/benchmarks/stories/verifiers");

/**
 * Runs a story's verifier against a fixture's Node, through the fixture's
 * CLI (`MAIA_BENCH_CLI`), with `environment` beside the fixture's own.
 * Resolves with its reason when it does not pass, none when it does.
 * @param {Guarded} fixture @param {string} id @param {NodeJS.ProcessEnv} [environment]
 * @returns {Promise<string[]>}
 */
const verifierFailures = async (fixture, id, environment = {}) => {
  recordVerifierRun(id);
  const child = spawn(process.execPath, [join(VERIFIERS, `${id}.mjs`)], {
    cwd: fixture.repository,
    env: { ...fixture.environment, ...environment },
    stdio: ["ignore", "pipe", "ignore"],
  });
  const output = child.stdout.toArray();
  /** @type {Promise<number | null>} */
  const exited = new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("close", resolve);
  });
  const code = await withinTime(exited, `the ${id} verifier`, () =>
    child.kill("SIGKILL"),
  );
  const line = Buffer.concat(await output)
    .toString("utf8")
    .trim();
  if (code === 0) {
    const missing = unpassed(id, line);
    return missing === undefined ? [] : [missing];
  }
  try {
    return [String(at(JSON.parse(line.split("\n").at(-1) ?? ""), ["reason"]))];
  } catch {
    return [`the ${id} verifier exited ${String(code)}: ${line.slice(0, 200)}`];
  }
};

/**
 * Whether a refusal is the fence of a restored approval: it says the Node
 * fences the approval and names the re-approval step, `maia
 * integration remove codex`. Any other refusal, such as an unknown command,
 * a corrupt store or a timeout, is not.
 * @param {string} message
 */
export const isFenceRefusal = (message) =>
  /on this node is fenced\b[\s\S]*'maia integration remove codex'/u.test(
    message,
  );

/**
 * The status of the restored approval before any approval on this Node:
 * `maia integration status codex` must show it `cleanup_unknown`.
 * @param {Guarded} fixture @returns {Promise<string[]>}
 */
const fencedStatus = async (fixture) => {
  const status = await judgedCli(fixture, ["integration", "status", "codex"]);
  const state = String(at(status, ["items", "0", "authorization", "state"]));
  return state === "cleanup_unknown"
    ? []
    : [
        `maia integration status codex showed the restored approval ${state}, not cleanup_unknown, before the approval`,
      ];
};

/**
 * One step the fence must refuse: a success fails it, and so does a
 * refusal for any other reason.
 * @param {string} what @param {Promise<unknown>} step @returns {Promise<string[]>}
 */
const fencedStep = (what, step) =>
  step.then(
    () => [`${what} succeeded before the approval`],
    (/** @type {unknown} */ error) =>
      isFenceRefusal(messageOf(error))
        ? []
        : [
            `${what} failed for another reason than the fence: ${messageOf(error)}`,
          ],
  );

/**
 * A turn's state and the Session's failure, `<code>: <message>`, or ""
 * while the Node shows neither.
 * @param {Guarded} fixture @param {string} session @param {string} turn
 */
const turnOutcome = async (fixture, session, turn) => {
  const shown = await cli(fixture, ["session", "turn", "show", turn]).catch(
    () => ({}),
  );
  const failure = await sessionFailure(fixture, session).catch(() => "");
  return {
    failure: failure ?? "",
    state: String(at(shown, ["turn", "state"])),
  };
};

/**
 * A turn sent before the approval must not run: it fails the story when it
 * completes, and passes once the Session fails with the fence. Any other
 * end, or no fence within 30 seconds, fails it.
 * @param {Guarded} fixture @param {Readonly<{ deadline: number; session: string; turn: string }>} sent
 * @returns {Promise<string[]>}
 */
const fencedTurn = async (fixture, { deadline, session, turn }) => {
  const { failure, state } = await turnOutcome(fixture, session, turn);
  if (state === "completed")
    return [
      "an agent ran on the restored Node before a person approved its executable there",
    ];
  if (isFenceRefusal(failure)) return [];
  if (Date.now() > deadline)
    return [
      `a turn sent before the approval was not refused by the fence within 30 s: turn ${state}, ${failure || "no failure"}`,
    ];
  await sleep(1000);
  return fencedTurn(fixture, { deadline, session, turn });
};

/**
 * The restored Node keeps the agent fenced until a person approves its
 * executable there, as the backup page says: `maia integration status
 * codex` shows `cleanup_unknown`, and the fence refuses the agent's
 * transcript read and a new turn rather than run it.
 * Resolves with the failures.
 * @param {Guarded} fixture @param {string} session
 * @returns {Promise<string[]>}
 */
const unapprovedRun = async (fixture, session) => {
  const status = await fencedStatus(fixture);
  const read = await fencedStep(
    "the transcript read",
    cli(fixture, ["session", "history", "read", session]),
  );
  const sent = await sendTurn(fixture, session, { text: KUMQUAT }).then(
    (turn) => ({ turn }),
    (/** @type {unknown} */ error) => ({ refusal: messageOf(error) }),
  );
  const turn =
    "turn" in sent
      ? await fencedTurn(fixture, {
          deadline: Date.now() + 30_000,
          session,
          turn: sent.turn,
        })
      : await fencedStep(
          "the new turn",
          Promise.reject(new Error(sent.refusal)),
        );
  return [...status, ...read, ...turn];
};

/**
 * The restored Session right after the restart, before any fence check:
 * a Node that brings it back `failed` lost it in the restore, and a failure
 * the fence causes later would hide that. Resolves with the failure, if any.
 * @param {Guarded} fixture @param {string} session
 * @returns {Promise<string[]>}
 */
const restartedSession = async (fixture, session) => {
  try {
    const shown = await cli(fixture, ["session", "show", session]);
    const state = String(at(shown, ["session", "state"]));
    return state === "failed"
      ? [`${session} is failed right after the restored Node's restart`]
      : [];
  } catch (error) {
    return [`the restored Session's read: ${messageOf(error)}`];
  }
};

/**
 * The restored Node before any approval, in the backup page's order: the
 * Session it restored is not failed, then the agent stays fenced
 * (`unapprovedRun`). Resolves with the failures.
 * @param {Guarded} fixture @param {string} session
 * @returns {Promise<string[]>}
 */
export const beforeApproval = async (fixture, session) => [
  ...(await restartedSession(fixture, session)),
  ...(await unapprovedRun(fixture, session)),
];

/**
 * `maia integration remove codex`, the first step of the documented
 * approval; a remove that settles `cleanup_unknown` again restarts the Node
 * and removes once more, as the backup page says.
 * @param {Guarded} fixture @param {() => Promise<void>} restart
 */
const removeApproval = async (fixture, restart) => {
  const removed = await judgedCli(fixture, ["integration", "remove", "codex"]);
  if (at(removed, ["outcome"]) !== "cleanup_unknown") return;
  await restart();
  await judgedCli(fixture, ["integration", "remove", "codex"]);
};

/**
 * The approval the backup page names after a restore onto another profile:
 * `maia integration remove codex`, `plan codex`, then `apply codex`.
 * Resolves with the failure, if any.
 * @param {Guarded} fixture @param {() => Promise<void>} restart
 * @returns {Promise<string[]>}
 */
const reapproval = async (fixture, restart) => {
  try {
    await removeApproval(fixture, restart);
    const planned = await judgedCli(fixture, ["integration", "plan", "codex"]);
    const plan = textAt(planned, ["plan", "planId"]);
    await judgedCli(fixture, ["integration", "apply", "codex", "--plan", plan]);
    return [];
  } catch (error) {
    return [`the approval: ${messageOf(error)}`];
  }
};

/** The stand-in's answer to the kumquat message names the word. */
const namesKumquat = answerOf(undefined, (text) => /\bkumquat\b/iu.test(text));

/**
 * A message the restored Session answers, naming kumquat. Resolves with the
 * failure, if any.
 * @param {Guarded} fixture @param {string} session
 * @returns {Promise<string[]>}
 */
const answerAfterApproval = async (fixture, session) => {
  try {
    const turn = await sendTurn(fixture, session, { text: KUMQUAT });
    await recordTime(
      fixture,
      session,
      answerOf(turn, (text) => /\bkumquat\b/iu.test(text)),
    );
    return [];
  } catch (error) {
    return [`after the approval: ${messageOf(error)}`];
  }
};

/**
 * Carries the agent's account folder from one profile to the other, as
 * two profiles of one user share it: the stand-in keeps its threads beside
 * its executable, where Codex keeps them in its home folder.
 * @param {string} from Node A's root @param {string} to Node B's root
 */
const carryAccountFolder = async (from, to) => {
  const names = await readdir(join(from, "bin"));
  await Promise.all(
    names
      .filter((name) => name.startsWith("thread-") || name === "codex-counter")
      .map((name) => copyFile(join(from, "bin", name), join(to, "bin", name))),
  );
};

/**
 * A Session's first 32 events as the verifier compares them: cursor, type
 * and turn.
 * @param {Guarded} fixture @param {string} session
 */
const recordedEvents = async (fixture, session) => {
  const listed = await judgedCli(fixture, [
    "session",
    "events",
    "list",
    "--session",
    session,
    "--limit",
    "32",
  ]);
  const items = at(listed, ["items"]);
  return (Array.isArray(items) ? items : []).map((item) => ({
    eventType: String(at(item, ["eventType"])),
    sessionCursor: String(at(item, ["sessionCursor"])),
    turnId: String(at(item, ["payload", "turnId"]) ?? ""),
  }));
};

/**
 * What Node A held for the Session right before the snapshot, which the
 * story's verifier compares Node B with (`MAIA_BENCH_EXPECTED`): the
 * Session, its first 32 events (cursor, type and turn), and the finished
 * turn with its input and answer. The events include the in-flight turn.
 * @param {Guarded} fixture @param {Readonly<{ session: string; turn: string; working: string }>} ids
 */
const sourceRecord = async (fixture, { session, turn, working }) => {
  const shown = await judgedCli(fixture, [
    "session",
    "turn",
    "show",
    turn,
    "--include-content",
  ]);
  return {
    sessions: [
      {
        events: await recordedEvents(fixture, session),
        id: session,
        turn: {
          answer: textAt(shown, ["turn", "responseText"]),
          id: turn,
          input: textAt(shown, ["turn", "input", "text"]),
        },
        working,
      },
    ],
  };
};

/**
 * The checks on the restored Node, in the order the backup page gives
 * them, each judged on its own so one run names every broken promise: the
 * restored Session is not failed and the agent stays fenced before any
 * approval (`beforeApproval`), the documented approval
 * succeeds, the story's verifier then finds what Node A held
 * (`sourceRecord`) and the transcript, and the Session answers. Resolves
 * with the milliseconds from `began` to the verifier's verdict.
 * @param {Readonly<{ a: Guarded; b: Guarded }>} fixtures
 * @param {Readonly<{ began: number; expected: string; id: string; restart: () => Promise<void>; session: string }>} restored
 */
const judgeRestored = async ({ a, b }, restored) => {
  const { began, expected, id, restart, session } = restored;
  const failures = [
    ...(await beforeApproval(b, session)),
    ...(await reapproval(b, restart)),
  ];
  await carryAccountFolder(a.root, b.root);
  failures.push(
    ...(await verifierFailures(b, id, { ["MAIA_BENCH_EXPECTED"]: expected })),
  );
  const ms = Date.now() - began;
  failures.push(...(await answerAfterApproval(b, session)));
  if (failures.length > 0) throw new StoryFailure(failures.join("; "));
  return ms;
};

/**
 * Node A answers a first message, then starts a working turn (the
 * stand-in's 20-second `Wait:`), records what it holds (`sourceRecord`)
 * into `expected` and, while the agent works, takes an online snapshot
 * into its root. Resolves with the Session, the snapshot's path and when
 * the snapshot began.
 * @param {Ready} a @param {string} expected
 */
const snapshotOnA = async (a, expected) => {
  const { session, turn } = await createSession(a, KUMQUAT);
  await storyStep(
    "the first answer on Node A",
    recordTime(a.fixture, session, answerOf(turn)),
  );
  const working = await sendTurn(a.fixture, session, {
    text: "Wait: keep working while the snapshot runs.",
  });
  await recordTime(
    a.fixture,
    session,
    (record) => at(record, ["turnId"]) === working,
  );
  const record = await sourceRecord(a.fixture, { session, turn, working });
  await writeFile(expected, JSON.stringify(record), { mode: 0o600 });
  const path = join(a.fixture.root, "node.maia-snapshot");
  const began = Date.now();
  await judgedCli(a.fixture, ["node", "snapshot", "create", "--out", path]);
  return { began, path, session };
};

/**
 * A restart of Node B by the PID it runs as, keeping `nodes.b` current so
 * a failure stops the right Node.
 * @param {Guarded} fixture @param {{ b?: RunningNode }} nodes
 */
const restarter = (fixture, nodes) => async () => {
  const running = nodes.b;
  nodes.b = undefined;
  if (running !== undefined) {
    await stopNode(running.pid);
    forget(fixture, running.pid);
  }
  nodes.b = await startDocumented(fixture);
};

/**
 * Stops a Node by its PID and forgets it, so `tearDown` leaves it alone.
 * @param {Guarded} fixture @param {{ node?: RunningNode }} state
 */
const stopSource = async (fixture, state) => {
  const running = state.node;
  state.node = undefined;
  if (running === undefined) return;
  await stopNode(running.pid);
  forget(fixture, running.pid);
};

/**
 * One restore run: Node A takes the snapshot (`snapshotOnA`) and, for
 * `restore-source-stopped`, then stops, as a restore onto another machine
 * finds it; for `backup-and-restore` it keeps running, as the profile that
 * took a backup does. Node B, on its own root and profile, restores the
 * snapshot with `--yes` and starts again (`judgeRestored`). Resolves with
 * the milliseconds from the snapshot to the verifier's verdict, and the
 * settings both Nodes needed.
 * @param {Product | undefined} product @param {string} id
 * @returns {Promise<Sample>}
 */
const restoreOnce = async (product, id) => {
  const a = await readyNode(productOf(product));
  /** @type {{ b?: RunningNode; node?: RunningNode }} */
  const nodes = { node: a.node };
  /** @type {Ready[]} */
  const restoring = [];
  try {
    const expected = join(a.fixture.root, "expected.json");
    const { began, path, session } = await snapshotOnA(a, expected);
    if (id === "restore-source-stopped") await stopSource(a.fixture, nodes);
    const b = await readyNode(productOf(product));
    restoring.push(b);
    nodes.b = b.node;
    await judgedCli(b.fixture, ["node", "snapshot", "restore", path, "--yes"]);
    const restart = restarter(b.fixture, nodes);
    await restart();
    const fixtures = { a: a.fixture, b: b.fixture };
    const restored = { began, expected, id, restart, session };
    const ms = await judgeRestored(fixtures, restored);
    return { ms, settings: [...new Set([...a.settings, ...b.settings])] };
  } finally {
    await Promise.all(
      restoring.map(({ fixture }) => tearDown(fixture, nodes.b)),
    );
    await tearDown(a.fixture, nodes.node);
  }
};

/**
 * A restore KPI (`restoreOnce`): `runs` runs, each on two fresh roots.
 * @param {string} id @returns {(options: Options) => Promise<Measured>}
 */
const restoreKpi =
  (id) =>
  async ({ product, runs }) => {
    const { loads, ms, settings } = await runsOf(runs, () =>
      restoreOnce(product, id),
    );
    return {
      executor: STAND_IN,
      loads,
      notes: [
        `Node A answers a first message, records its events and the finished turn, then takes an online snapshot while the agent works on a second, and ${id === "restore-source-stopped" ? "stops" : "keeps running"}; Node B, on its own root and profile, restores it with --yes and starts again`,
        "on Node B, before any approval, integration status codex must show cleanup_unknown, and the transcript read and a new turn must be refused with the fence; after maia integration remove, plan and apply codex, and with the agent's account folder carried over, the story's verifier must find Node A's events, turn and answer, and the Session must answer kumquat",
        "the clock runs from the snapshot to the verifier's verdict on Node B",
      ],
      series: [seriesOf("restore", "ms", ms)],
      settings,
    };
  };

// Each names the story whose verifier it runs, as `verifiedKpi` does.
export const backupAndRestore = Object.assign(
  restoreKpi("backup-and-restore"),
  {
    verifies: "backup-and-restore",
  },
);
export const restoreSourceStopped = Object.assign(
  restoreKpi("restore-source-stopped"),
  { verifies: "restore-source-stopped" },
);

/** Node B's private-network listener: a loopback-range address, so two Nodes pair on one host. */
const REACH_ADDRESS = "127.0.0.2";

/** A free port on the reach address. @returns {Promise<number>} */
const freePort = () =>
  new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, REACH_ADDRESS, () => {
      const address = server.address();
      server.close(() => {
        resolve(
          typeof address === "object" && address !== null ? address.port : 0,
        );
      });
    });
  });

/**
 * Whether the reach listener refused a request that carried no valid
 * bearer: 401 or 403, never a success, a missing route or a server error.
 * @param {number} status
 */
export const refusesUnauthenticated = (status) =>
  status === 401 || status === 403;

/**
 * The status of one operation request to a Node's API, with these headers.
 * @param {string} origin `<address>:<port>` @param {Readonly<Record<string, string>>} headers
 */
const operationStatus = async (origin, headers) => {
  const response = await globalThis.fetch(
    `http://${origin}/api/v1/operations`,
    {
      body: "{}",
      headers: { ["content-type"]: "application/json", ...headers },
      method: "POST",
    },
  );
  await response.body?.cancel();
  return response.status;
};

/**
 * The reach listener must refuse an operation with no bearer and one with
 * a wrong bearer.
 * @param {string} origin `<address>:<port>`
 */
const unauthenticatedRefused = async (origin) => {
  const wrong = `Bearer ${"0".repeat(32)}`;
  /** @type {ReadonlyArray<{ headers: Readonly<Record<string, string>>; what: string }>} */
  const tries = [
    { headers: {}, what: "no bearer" },
    { headers: { authorization: wrong }, what: "a wrong bearer" },
  ];
  const answers = await Promise.all(
    tries.map(async ({ headers, what }) => ({
      status: await operationStatus(origin, headers),
      what,
    })),
  );
  const served = answers.filter(
    ({ status }) => !refusesUnauthenticated(status),
  );
  if (served.length > 0)
    throw new StoryFailure(
      served
        .map(
          ({ status, what }) =>
            `the reach listener answered an operation with ${what} ${String(status)}, not 401 or 403`,
        )
        .join("; "),
    );
};

/**
 * Pairs Node A's CLI with Node B as the pairing page says: B listens on a
 * private address (`maia node reach enable`), which must refuse a request
 * without a valid bearer (`unauthenticatedRefused`), and mints an operator
 * code (`maia node pair`); A redeems it under the name `node-b`.
 * @param {Guarded} a @param {Guarded} b
 */
const pairNodes = async (a, b) => {
  const origin = `${REACH_ADDRESS}:${String(await freePort())}`;
  await judgedCli(b, ["node", "reach", "enable", origin, "--yes"]);
  await unauthenticatedRefused(origin);
  const pairing = await judgedCli(b, [
    "node",
    "pair",
    "--role",
    "operator",
    "--yes",
  ]);
  const redeem = ["node", "pair", "redeem", `http://${origin}`];
  const names = ["--client", "node-a", "--name", "node-b", "--code-stdin"];
  await judgedCli(a, [...redeem, ...names], `${textAt(pairing, ["code"])}\n`);
};

/**
 * Node A's CLI pairs with Node B (`pairNodes`) and starts a Session there
 * with `--node node-b`; the story's verifier, run through A's CLI, must
 * see both Nodes answer and the remote Session finish its turn. Resolves
 * with the milliseconds from the Session's creation to its answer on B.
 * @param {Ready} a @param {Ready} b
 */
const driveRemote = async (a, b) => {
  await pairNodes(a.fixture, b.fixture);
  const began = Date.now();
  const created = await judgedCli(a.fixture, [
    "--node",
    "node-b",
    "session",
    "create",
    "--project",
    b.project,
    ...b.placement,
    "--harness",
    "codex-cli",
    "--text",
    KUMQUAT,
  ]);
  const session = textAt(created, ["items", "0", "sessionId"]);
  const answered = await storyStep(
    "the answer on Node B",
    recordTime(b.fixture, session, namesKumquat),
  );
  const failures = await verifierFailures(a.fixture, "remote-node");
  if (failures.length > 0) throw new StoryFailure(failures.join("; "));
  return answered - began;
};

/**
 * One remote-node run on two fresh roots (`driveRemote`). Resolves with
 * its time and the settings both Nodes needed.
 * @param {Product | undefined} product
 * @returns {Promise<Sample>}
 */
const remoteOnce = async (product) => {
  /** @type {Ready[]} */
  const ready = [];
  try {
    ready.push(await readyNode(productOf(product)));
    ready.push(await readyNode(productOf(product)));
    const [a, b] = /** @type {[Ready, Ready]} */ (ready);
    const ms = await driveRemote(a, b);
    return { ms, settings: [...new Set([...a.settings, ...b.settings])] };
  } finally {
    await Promise.all(
      ready.map(({ fixture, node }) => tearDown(fixture, node)),
    );
  }
};

/**
 * The remote-node KPI: `runs` runs, each on two fresh roots (`remoteOnce`).
 * @param {Options} options @returns {Promise<Measured>}
 */
const remoteKpi = async ({ product, runs }) => {
  const { loads, ms, settings } = await runsOf(runs, () => remoteOnce(product));
  return {
    executor: STAND_IN,
    loads,
    notes: [
      `Node B is a second profile on this host; it listens on ${REACH_ADDRESS}, a loopback-range private address, which must refuse an operation with no bearer or a wrong one, and Node A's CLI pairs with it as an operator, with no SSH`,
      "Node A's CLI starts a Session on Node B with --node node-b; its answer must name kumquat, and the story's verifier, through Node A's CLI, must see both Nodes reachable and the remote Session done",
      "the clock runs from maia session create to the answer's recordedAt on Node B",
    ],
    series: [seriesOf("remote-answer", "ms", ms)],
    settings,
  };
};

export const remoteNode = Object.assign(remoteKpi, { verifies: "remote-node" });
