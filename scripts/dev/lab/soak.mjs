import { execFile, spawn } from "node:child_process";
import console from "node:console";
import { createHash } from "node:crypto";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  statSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import process from "node:process";
import { setTimeout as delay } from "node:timers/promises";

import { runRepositoryGit } from "../../lib/process.mjs";
import {
  nodeState,
  processIsAlive,
  profileTemporaryDirectory,
} from "../isolation.mjs";
import { nodeBuildCommand } from "../node.mjs";
import { readNodeSetting, writeNodeSetting } from "../node-config.mjs";

import { failure } from "./connect.mjs";
import { pick, text } from "./json.mjs";
import {
  labDirectories,
  labRoot,
  leafFlags,
  makeDirectory,
  until,
  writeLeaf,
} from "./record.mjs";
import { writeManifest } from "./smoke.mjs";
import {
  actionStats,
  actionWeights,
  allowedWorktrees,
  classify,
  classifyExit,
  confirmedSuspects,
  excessWorktrees,
  githubRepository,
  growthFindings,
  isLabNodeCommand,
  leftoversOf,
  orphansOf,
  parseCommands,
  projectPathOf,
  recoveryAlerts,
  recoveryWaitMilliseconds,
  redactMessage,
  seededRandom,
  segmentGrowth,
  seqGaps,
  soakPrompt,
  strayProcesses,
  stuckTurns,
  tally,
  turnEnding,
  weightedChoice,
} from "./soak-rules.mjs";
import {
  connectionName,
  descendantPids,
  identityOf,
  messageOf,
  parseProcesses,
  prepareNode,
  runIdOf,
  stopSession,
  withGateway,
} from "./stress.mjs";

/**
 * `pnpm dev:lab scenario soak` runs a synthetic team on the running lab Nodes
 * for minutes or hours: one actor per Node takes a seeded, weighted choice of
 * everyday actions at a steady pace against Codex Sessions on the offline
 * gateway. A sampler reads each Node's health once a minute, the rules of
 * soak-rules.mjs turn the samples into alerts, and a schedule restarts, kills
 * or updates Nodes through the lab's own start. Whatever happens, it archives
 * every Session it created before it closes the gateway (D-133).
 */

/** @typedef {import("./record.mjs").Lab} Lab */
/** @typedef {import("./record.mjs").LabNode} LabNode */
/** @typedef {import("./cli.mjs").Cli} Cli */
/** @typedef {import("./cli.mjs").CliAsync} CliAsync */
/** @typedef {import("./stress.mjs").ProcessRow} ProcessRow */
/** @typedef {import("./soak-rules.mjs").ActionName} ActionName */
/** @typedef {import("./soak-rules.mjs").ActionRecord} ActionRecord */
/** @typedef {import("./soak-rules.mjs").Baseline} Baseline */
/** @typedef {import("./soak-rules.mjs").CommandRow} CommandRow */
/** @typedef {import("./soak-rules.mjs").Fault} Fault */
/** @typedef {import("./soak-rules.mjs").SoakOptions} SoakOptions */
/** @typedef {Readonly<{ kind: string; node: string; severity: "error" | "info" | "warn"; t: string } & Readonly<Record<string, unknown>>>} Alert */
/** @typedef {Readonly<{ start: (node: LabNode) => Promise<unknown>; stop: (node: LabNode) => Promise<unknown> }>} NodeHost Starts a stopped lab Node and waits for its descriptor, or stops one through the SDK and waits for it to exit; lab.mjs supplies both. */
/** @typedef {Readonly<{ cli: CliAsync; cliSync: Cli; gatewayPort: number; host: NodeHost; lab: Lab; now?: () => Date; options: SoakOptions; root: string; sampleMilliseconds?: number; signal?: AbortSignal }>} SoakInput */
/** @typedef {{ archivedAt?: number | undefined; coding: boolean; cursor: number; id: string; projectId: string; state: "archived" | "live" | "stopped" }} TrackedSession */
/** @typedef {{ excused: boolean; sessionId: string; since: number; state: string }} Turn A turn the soak watches until it ends; excused once a planned fault or the soak's own stop could fail or lose it. */
/** @typedef {Readonly<{ id: string; path: string; repository?: string | undefined }>} SoakProject */
/** @typedef {Readonly<{ at: number; commands: ReadonlyArray<CommandRow>; rows: ReadonlyArray<ProcessRow> }>} HostTable */
/** @typedef {Readonly<{ code?: string | undefined; ok: boolean; raw: unknown; value: unknown }>} Called */
/** @typedef {Readonly<{ processes: ReadonlyArray<string>; tempEntries: number; worktrees: number }>} Leftovers */
/** @typedef {Readonly<{ first: number; last: number; peak: number }>} Span */
/** @typedef {Readonly<Record<string, number>>} Counts */
/** @typedef {import("./soak-rules.mjs").ActionStats} ActionStats */
/** @typedef {Readonly<{ actions: ActionStats; alerts: Counts; byAction: Readonly<Record<string, Counts>>; dbWalBytes?: Span | undefined; fds?: Span | undefined; name: string; pids: ReadonlyArray<unknown>; rssBytes?: Span | undefined; sampler: ActionStats; threads?: Span | undefined; turnEnds: Counts }>} NodeSummary */
/** @typedef {Readonly<{ alerts: Counts; blocked: ReadonlyArray<string>; finishedAt: string; interrupted: boolean; leftovers: Readonly<Record<string, Leftovers>>; minutes: number; nodes: ReadonlyArray<NodeSummary>; run: string; seed: number; seqGaps: number; unresolved: ReadonlyArray<string> }>} SoakSummary */
/** @typedef {Readonly<{ directory: string; failed: boolean; summary: SoakSummary }>} SoakResult */
/** @typedef {Readonly<{ action: string; arguments_: ReadonlyArray<string>; ids?: (value: unknown) => Readonly<{ sessionId?: string | undefined; turnId?: string | undefined }>; input?: string; op: string; sessionId?: string | undefined }>} Call */
/**
 * @typedef {{
 *   baseline: Baseline & Readonly<{ worktrees: number }>;
 *   busy: Promise<unknown>;
 *   cap: number;
 *   connectionId: string;
 *   cpu?: Readonly<{ at: number; milliseconds: number }> | undefined;
 *   ended: Set<string>;
 *   exclusive: Promise<unknown>;
 *   history: Array<Readonly<Record<string, unknown>>>;
 *   inFlight: number;
 *   nextPanelAt: number;
 *   node: LabNode;
 *   noticed: Set<string>;
 *   ordinal: number;
 *   paused: boolean;
 *   pid?: number | undefined;
 *   projects: ReadonlyArray<SoakProject>;
 *   random: () => number;
 *   recovery?: { resolve: (milliseconds: number) => void; since: number } | undefined;
 *   routineId?: string | undefined;
 *   sessions: Map<string, TrackedSession>;
 *   started?: string | undefined;
 *   turnEnds: Record<string, number>;
 *   turns: Map<string, Turn>;
 * }} Actor
 */
/**
 * @typedef {Readonly<{
 *   actors: Array<Actor>;
 *   alerts: Array<Alert>;
 *   clock: { endsAt: number; loadStartedAt: number };
 *   directory: string;
 *   faultActive: Set<string>;
 *   faultsHalted: { value: boolean };
 *   formerRoots: Set<number>;
 *   gaps: Array<Readonly<{ missing: ReadonlyArray<number>; node: string; sessionId: string }>>;
 *   halt: AbortSignal;
 *   input: SoakInput;
 *   plannedPids: Set<number>;
 *   records: Array<ActionRecord>;
 *   run: string;
 *   samples: Array<Readonly<Record<string, unknown>>>;
 *   seenBelow: Set<string>;
 *   startedAt: number;
 *   suspects: Set<string>;
 *   unresolved: Array<string>;
 * }>} Soak
 */

const model = "soak-model";
const mebibyte = 1024 * 1024;
const callTimeoutMilliseconds = 60_000;
const defaultSampleMilliseconds = 60_000;
const panelEveryMilliseconds = 600_000;
const settleMilliseconds = 60_000;
const readyMilliseconds = 60_000;
const ownActions = new Set(["cleanup", "fault", "sample"]);

/* ---- Small tools. ---- */

/** Pauses for the time, or less when the signal aborts; never throws. @param {number} milliseconds @param {AbortSignal} signal */
const rest = async (milliseconds, signal) => {
  await delay(Math.max(0, milliseconds), undefined, { signal }).catch(
    () => "aborted",
  );
};

/** Runs the work for each item, one after the other. @template T, R @param {ReadonlyArray<T>} items @param {(item: T) => Promise<R>} work @returns {Promise<ReadonlyArray<R>>} */
const inTurn = (items, work) =>
  items.reduce(
    (done, item) =>
      done.then(async (results) => [...results, await work(item)]),
    Promise.resolve(/** @type {ReadonlyArray<R>} */ ([])),
  );

/** Runs the work after every earlier exclusive work of the actor, so a sample and a fault never overlap. @template T @param {Actor} actor @param {() => Promise<T>} work @returns {Promise<T>} */
const exclusively = (actor, work) => {
  const next = actor.exclusive.then(work, work);
  actor.exclusive = next.catch(() => "settled");
  return next;
};

/** @template T @param {() => number} random @param {ReadonlyArray<T>} items @returns {T | undefined} */
const pickOne = (random, items) => items[Math.floor(random() * items.length)];

/** A CLI argument list from one line of words; for lines whose values hold no space, as IDs and numbers. @param {string} line */
const words = (line) => line.split(" ");

/** @param {unknown} value */
const resultOf = (value) => pick(value, "result", "result");

/** @param {unknown} value @returns {ReadonlyArray<unknown>} */
const listOf = (value) =>
  Array.isArray(value) ? /** @type {ReadonlyArray<unknown>} */ (value) : [];

/** Text for the run files, the home folder as `$HOME`. @param {string} line */
const withoutHome = (line) => {
  const home = homedir();
  return home === "" ? line : line.replaceAll(home, "$HOME");
};

/** A command's output, read without blocking the gateway this process serves; a failure gives undefined. @param {string} command @param {ReadonlyArray<string>} arguments_ @returns {Promise<string | undefined>} */
const output = (command, arguments_) =>
  new Promise((resolvePromise) => {
    execFile(
      command,
      [...arguments_],
      { encoding: "utf8", maxBuffer: 64 * mebibyte, timeout: 30_000 },
      (error, stdout) => {
        resolvePromise(error === null ? stdout : undefined);
      },
    );
  });

/** Lines of output after a header line. @param {string | undefined} lines */
const rowsAfterHeader = (lines) =>
  lines === undefined
    ? undefined
    : lines.split("\n").filter((line) => line.trim() !== "").length - 1;

/** @param {string} path */
const sizeOf = (path) => statSync(path, { throwIfNoEntry: false })?.size ?? 0;

/** @param {string} path */
const entriesOf = (path) => (existsSync(path) ? readdirSync(path).length : 0);

/* ---- Evidence. ---- */

/** Writes one line to a run file. @param {Soak} soak @param {string} file @param {unknown} value */
const append = (soak, file, value) => {
  writeLeaf(join(soak.directory, file), `${JSON.stringify(value)}\n`, true);
};

/** Records an alert in alerts.ndjson and on stderr. @param {Soak} soak @param {Omit<Alert, "t">} alert */
const raise = (soak, alert) => {
  const line = /** @type {Alert} */ ({
    t: new Date().toISOString(),
    ...alert,
    ...(typeof alert.message === "string"
      ? { message: withoutHome(alert.message) }
      : {}),
  });
  soak.alerts.push(line);
  append(soak, "alerts.ndjson", line);
  const { kind, node, severity, ...detail } = alert;
  console.error(
    `soak alert [${String(severity)}] Node ${String(node)} ${String(kind)}: ${JSON.stringify(detail)}`,
  );
};

/** Raises an alert once per key. @param {Soak} soak @param {Readonly<{ actor: Actor; key: string }>} once @param {Omit<Alert, "t">} alert */
const raiseOnce = (soak, { actor, key }, alert) => {
  if (actor.noticed.has(key)) return;
  actor.noticed.add(key);
  raise(soak, alert);
};

/** Logs one timed step; the first success of the actor's own after a fault ends the Node's recovery. @param {Soak} soak @param {Actor} actor @param {ActionRecord} record */
const log = (soak, actor, record) => {
  soak.records.push(record);
  append(soak, "actions.ndjson", record);
  if (
    record.outcome === "ok" &&
    actor.recovery !== undefined &&
    !ownActions.has(record.action)
  ) {
    actor.recovery.resolve(performance.now() - actor.recovery.since);
    actor.recovery = undefined;
  }
};

/** Runs one timed CLI call on the actor's Node and logs it. @param {Soak} soak @param {Actor} actor @param {Call} step @returns {Promise<Called>} */
const call = async (soak, actor, step) => {
  const begun = performance.now();
  const result = await soak.input.cli(actor.node, step.arguments_, {
    ...(step.input === undefined ? {} : { input: step.input }),
    timeout: callTimeoutMilliseconds,
  });
  const code = text(pick(result.value, "error", "code"));
  const message = text(pick(result.value, "error", "message"));
  const planned = soak.faultActive.has(actor.node.name);
  const outcome = classify({ code, exit: result.status, planned });
  log(soak, actor, {
    action: step.action,
    code,
    exit: result.status,
    ...(outcome === "ok" || message === undefined
      ? {}
      : { message: redactMessage(message, homedir()) }),
    ms: Math.round(performance.now() - begun),
    node: actor.node.name,
    op: step.op,
    outcome,
    sessionId: step.sessionId,
    t: new Date().toISOString(),
    ...step.ids?.(result.value),
  });
  const ok = outcome === "ok";
  return { code, ok, raw: result.value, value: resultOf(result.value) };
};

/* ---- The actor's books. ---- */

/** @param {Actor} actor @param {ReadonlyArray<TrackedSession["state"]>} states */
const sessionsIn = (actor, states) =>
  [...actor.sessions.values()].filter(({ state }) => states.includes(state));

/** @param {Actor} actor @param {Readonly<{ coding?: boolean; id: string; projectId: string }>} session */
const track = (actor, { coding = false, id, projectId }) => {
  if (!actor.sessions.has(id)) {
    actor.sessions.set(id, { coding, cursor: 0, id, projectId, state: "live" });
  }
};

/** Writes a turn's end to turns.ndjson and counts it; a failed or lost turn that nothing excuses raises an alert. @param {Soak} soak @param {Actor} actor @param {Turn & Readonly<{ turnId: string }>} turn */
const endTurn = (soak, actor, turn) => {
  const { excused, sessionId, since, state, turnId } = turn;
  actor.turns.delete(turnId);
  actor.ended.add(turnId);
  actor.turnEnds[state] = (actor.turnEnds[state] ?? 0) + 1;
  const node = actor.node.name;
  const ms = Date.now() - since;
  const line = { excused, ms, node, sessionId, state, turnId };
  append(soak, "turns.ndjson", { t: new Date().toISOString(), ...line });
  if (turnEnding(turn) === "alert") {
    raise(soak, { kind: `turn-${state}`, severity: "error", ...line });
  }
};

/** Folds what the soak learned of a turn into the books: open turns stay watched, and the soak writes an ended one once. @param {Soak} soak @param {Actor} actor @param {Readonly<{ sessionId: string; state?: string | undefined; turnId: string }>} seen */
const noteTurn = (soak, actor, { sessionId, state = "queued", turnId }) => {
  if (actor.ended.has(turnId)) return;
  const known = actor.turns.get(turnId);
  const turn = {
    excused: known?.excused ?? false,
    sessionId,
    since: known?.since ?? Date.now(),
    state,
  };
  if (turnEnding(turn) === "open") actor.turns.set(turnId, turn);
  else endTurn(soak, actor, { ...turn, turnId });
};

/** Excuses the open turns of a Session the soak is about to stop, interrupt or archive, or of every Session a planned fault holds. @param {Actor} actor @param {string} [sessionId] */
const excuseTurns = (actor, sessionId) => {
  [...actor.turns.values()]
    .filter((turn) => sessionId === undefined || turn.sessionId === sessionId)
    .forEach((turn) => {
      turn.excused = true;
    });
};

/** The next turn's prompt, held by the gateway for one of the given times. @param {Soak} soak @param {Actor} actor @param {ReadonlyArray<number>} holds */
const nextPrompt = (soak, actor, holds) => {
  actor.ordinal += 1;
  return soakPrompt({
    delayMilliseconds: pickOne(actor.random, holds) ?? 0,
    label: `soak ${soak.run} node ${actor.node.name} #${String(actor.ordinal)}`,
  });
};

/** A Session's revision, read right before a mutation that names it. @param {Soak} soak @param {Actor} actor @param {Readonly<{ action: string; sessionId: string }>} target */
const revisionOf = async (soak, actor, { action, sessionId }) => {
  const shown = await call(soak, actor, {
    action,
    arguments_: ["session", "show", sessionId],
    op: "session show",
    sessionId,
  });
  return text(pick(shown.value, "session", "revision"));
};

/** @param {unknown} item @returns {TrackedSession["state"]} */
const stateOf = (item) => {
  if (typeof pick(item, "archivedAt") === "string") return "archived";
  return pick(item, "state") === "stopped" ? "stopped" : "live";
};

/** Folds one listed Session into the books when this run created it: its state, when the Node archived it, and its latest turn. @param {Soak} soak @param {Actor} actor @param {Readonly<{ item: unknown; projectId: string }>} listed */
const book = (soak, actor, { item, projectId }) => {
  const id = text(pick(item, "id"));
  const created = Date.parse(String(pick(item, "createdAt")));
  if (id === undefined || !(created >= soak.startedAt)) return;
  const known = actor.sessions.get(id);
  const archived = Date.parse(String(pick(item, "archivedAt")));
  actor.sessions.set(id, {
    archivedAt:
      known?.archivedAt ?? (Number.isNaN(archived) ? undefined : archived),
    coding: known?.coding ?? false,
    cursor: known?.cursor ?? 0,
    id,
    projectId,
    state: stateOf(item),
  });
  const turnId = text(pick(item, "latestTurnId"));
  const state = text(pick(item, "latestTurnState"));
  if (turnId !== undefined)
    noteTurn(soak, actor, { sessionId: id, state, turnId });
};

/** Reads a Project's Sessions, page by page, into the books. @param {Soak} soak @param {Actor} actor @param {Readonly<{ action: string; after?: string; pages?: number; project: SoakProject }>} read @returns {Promise<void>} */
const listSessions = async (soak, actor, read) => {
  const { action, after, pages = 20, project } = read;
  const listed = await call(soak, actor, {
    action,
    arguments_: [
      "session",
      "list",
      "--project",
      project.id,
      "--limit",
      "100",
      ...(after === undefined ? [] : ["--after", after]),
    ],
    op: "session list",
  });
  listOf(pick(listed.value, "items")).forEach((item) => {
    book(soak, actor, { item, projectId: project.id });
  });
  const next = text(pick(listed.value, "nextCursor"));
  if (next !== undefined && pages > 1) {
    await listSessions(soak, actor, { ...read, after: next, pages: pages - 1 });
  }
};

/** Archives a Session at the revision it reads first; answers whether it did. @param {Soak} soak @param {Actor} actor @param {Readonly<{ action: string; session: TrackedSession }>} target */
const archive = async (soak, actor, { action, session }) => {
  const revision = await revisionOf(soak, actor, {
    action,
    sessionId: session.id,
  });
  if (revision === undefined) return false;
  excuseTurns(actor, session.id);
  const archived = await call(soak, actor, {
    action,
    arguments_: [
      "session",
      "archive",
      session.id,
      "--expected-revision",
      revision,
    ],
    op: "session archive",
    sessionId: session.id,
  });
  if (!archived.ok) return false;
  session.state = "archived";
  session.archivedAt ??= Date.now();
  return true;
};

/** Stops, then archives, the oldest live Session while the Node sits at its cap. @param {Soak} soak @param {Actor} actor */
const retire = async (soak, actor) => {
  const live = sessionsIn(actor, ["live"]);
  const [oldest] = live;
  if (oldest === undefined || live.length < actor.cap) return;
  const cli = soak.input.cli;
  excuseTurns(actor, oldest.id);
  if (await stopSession({ cli, node: actor.node }, oldest.id)) {
    oldest.state = "stopped";
  }
  await archive(soak, actor, { action: "retire", session: oldest });
};

/* ---- The actions of a working day. ---- */

/** @param {Soak} soak @param {Actor} actor @param {Readonly<{ coding: boolean; project: SoakProject }>} create */
const createArguments = (soak, actor, { coding, project }) => [
  "session",
  "create",
  "--project",
  project.id,
  "--connection",
  connectionName,
  "--harness",
  "codex-cli",
  "--model",
  model,
  ...(coding ? ["--base", "HEAD"] : []),
  "--text",
  nextPrompt(soak, actor, [2000, 8000, 20_000]),

  "--command-id",
  `${soak.run}-${actor.node.name}-${String(actor.ordinal)}`,
];

/** @param {unknown} value */
const createdIds = (value) => ({
  sessionId: text(pick(resultOf(value), "items", "0", "sessionId")),
  turnId: text(pick(resultOf(value), "items", "0", "turnId")),
});

/** Counts a coding create or fork in flight while it runs, since the Node makes the worktree before it answers. @template T @param {Actor} actor @param {boolean} coding @param {() => Promise<T>} work @returns {Promise<T>} */
const making = async (actor, coding, work) => {
  if (coding) actor.inFlight += 1;
  try {
    return await work();
  } finally {
    if (coding) actor.inFlight -= 1;
  }
};

/** Creates a Codex Session with a first turn, half of them coding Sessions in a worktree of their own, after retiring one at the cap. @param {Soak} soak @param {Actor} actor */
const create = async (soak, actor) => {
  const project = pickOne(actor.random, actor.projects);
  if (project === undefined) return;
  await listSessions(soak, actor, { action: "create", project });
  await retire(soak, actor);
  const coding = actor.random() < 0.5;
  const created = await making(actor, coding, () =>
    call(soak, actor, {
      action: "create",
      arguments_: createArguments(soak, actor, { coding, project }),
      ids: createdIds,
      op: "session create",
    }),
  );
  const { sessionId, turnId } = createdIds(created.raw);
  if (sessionId === undefined) return;
  track(actor, { coding, id: sessionId, projectId: project.id });
  if (turnId !== undefined) noteTurn(soak, actor, { sessionId, turnId });
};

/** Reads a page of a Session's events after the last one seen and checks that no cursor is missing. @param {Soak} soak @param {Actor} actor */
const events = async (soak, actor) => {
  const session = pickOne(actor.random, [...actor.sessions.values()]);
  if (session === undefined) return;
  const after = session.cursor;
  const listed = await call(soak, actor, {
    action: "events",
    arguments_: words(
      `session events list --session ${session.id} --after ${String(after)} --limit 32`,
    ),
    op: "session events list",
    sessionId: session.id,
  });
  const cursors = listOf(pick(listed.value, "items")).map((item) =>
    Number(pick(item, "sessionCursor")),
  );
  const missing = seqGaps(after, cursors);
  session.cursor = cursors.at(-1) ?? after;
  if (missing.length === 0) return;
  const where = {
    after,
    missing,
    node: actor.node.name,
    sessionId: session.id,
  };
  soak.gaps.push(where);
  raise(soak, { kind: "lost-events", severity: "error", ...where });
};

/** Forks a Session at its latest completed turn. @param {Soak} soak @param {Actor} actor */
const fork = async (soak, actor) => {
  const session = pickOne(actor.random, sessionsIn(actor, ["live", "stopped"]));
  if (session === undefined) return;
  await retire(soak, actor);
  const { coding } = session;
  const forked = await making(actor, coding, () =>
    call(soak, actor, {
      action: "fork",
      arguments_: ["session", "fork", session.id, "--yes"],
      ids: (value) => ({ turnId: text(pick(resultOf(value), "turnId")) }),
      op: "session fork",
      sessionId: session.id,
    }),
  );
  const id = text(pick(forked.value, "sessionId"));
  if (id === undefined) return;
  const { projectId } = session;
  track(actor, { coding, id, projectId });
  const turnId = text(pick(forked.value, "turnId"));
  if (turnId !== undefined) noteTurn(soak, actor, { sessionId: id, turnId });
};

/** Sets a goal on a Session, reads it, and clears it. @param {Soak} soak @param {Actor} actor */
const goal = async (soak, actor) => {
  const session = pickOne(actor.random, sessionsIn(actor, ["live", "stopped"]));
  if (session === undefined) return;
  const base = { action: "goal", sessionId: session.id };
  await call(soak, actor, {
    ...base,
    arguments_: [
      "goal",
      "set",
      session.id,
      "--budget-turns",
      "5",
      "--dod",
      "The reply names the soak run.",
    ],
    input: `Soak goal for run ${soak.run}.`,
    op: "goal set",
  });
  const show = ["goal", "show", session.id];
  await call(soak, actor, { ...base, arguments_: show, op: "goal show" });
  const clear = ["goal", "clear", session.id];
  await call(soak, actor, { ...base, arguments_: clear, op: "goal clear" });
};

/** Lists a live Session's turns: the running one and the queue. @param {Soak} soak @param {Actor} actor @param {Readonly<{ action: string; session: TrackedSession }>} target */
const queueOf = async (soak, actor, { action, session }) => {
  const listed = await call(soak, actor, {
    action,
    arguments_: words(`session turn queue list --session ${session.id}`),
    op: "turn queue list",
    sessionId: session.id,
  });
  return listed.value;
};

/** Interrupts the running turn of a live Session, when one runs. @param {Soak} soak @param {Actor} actor */
const interrupt = async (soak, actor) => {
  const session = pickOne(actor.random, sessionsIn(actor, ["live"]));
  if (session === undefined) return;
  const queue = await queueOf(soak, actor, { action: "interrupt", session });
  const turnId = text(pick(queue, "activeTurn", "id"));
  if (turnId === undefined) return;
  const target = { action: "interrupt", sessionId: session.id };
  const revision = await revisionOf(soak, actor, target);
  if (revision === undefined) return;
  excuseTurns(actor, session.id);
  await call(soak, actor, {
    ...target,
    arguments_: [
      "session",
      "turn",
      "interrupt",
      turnId,
      "--expected-session-revision",
      revision,
    ],
    ids: () => ({ turnId }),
    op: "turn interrupt",
  });
};

/** Lists the Sessions of a Project. @param {Soak} soak @param {Actor} actor */
const list = async (soak, actor) => {
  const project = pickOne(actor.random, actor.projects);
  if (project !== undefined) {
    await listSessions(soak, actor, { action: "list", project });
  }
};

/** Links a Session of a GitHub Project to a pull request and reads its status; a Node without host authority refuses the link. @param {Soak} soak @param {Actor} actor */
const pullRequest = async (soak, actor) => {
  const github = new Map(
    actor.projects.flatMap(({ id, repository }) =>
      repository === undefined ? [] : [[id, repository]],
    ),
  );
  const candidates = sessionsIn(actor, ["live", "stopped"]).filter(
    ({ projectId }) => github.has(projectId),
  );
  const session = pickOne(actor.random, candidates);
  const repository = github.get(session?.projectId ?? "");
  if (session === undefined || repository === undefined) return;
  const base = { action: "pr", sessionId: session.id };
  await call(soak, actor, {
    ...base,
    arguments_: [
      "pr",
      "link",
      session.id,
      "--repository",
      repository,
      "--number",
      "1",
    ],
    op: "pr link",
  });
  const status = ["pr", "status", session.id];
  await call(soak, actor, { ...base, arguments_: status, op: "pr status" });
};

/** Edits, promotes or cancels a queued turn of a live Session, when one waits. @param {Soak} soak @param {Actor} actor */
const queue = async (soak, actor) => {
  const session = pickOne(actor.random, sessionsIn(actor, ["live"]));
  if (session === undefined) return;
  const listed = await queueOf(soak, actor, { action: "queue", session });
  const item = pickOne(actor.random, listOf(pick(listed, "queue")));
  const turnId = text(pick(item, "id"));
  const revision = text(pick(item, "revision"));
  if (turnId === undefined || revision === undefined) return;
  const verbs = /** @type {const} */ (["edit", "edit", "promote", "cancel"]);
  const verb = pickOne(actor.random, verbs) ?? "edit";
  const edit = verb === "edit";
  await call(soak, actor, {
    action: "queue",
    arguments_: [
      "session",
      "turn",
      "queue",
      verb,
      turnId,
      "--expected-turn-revision",
      revision,
      ...(edit ? ["--prompt-stdin"] : []),
    ],
    ids: () => ({ turnId }),
    ...(edit ? { input: nextPrompt(soak, actor, [0, 2000]) } : {}),
    op: `turn queue ${verb}`,
    sessionId: session.id,
  });
};

/** Resumes a stopped Session after retiring one at the cap. @param {Soak} soak @param {Actor} actor */
const resume = async (soak, actor) => {
  const session = pickOne(actor.random, sessionsIn(actor, ["stopped"]));
  if (session === undefined) return;
  await retire(soak, actor);
  const target = { action: "resume", sessionId: session.id };
  const revision = await revisionOf(soak, actor, target);
  if (revision === undefined) return;
  const resumed = await call(soak, actor, {
    ...target,
    arguments_: [
      "session",
      "resume",
      session.id,
      "--expected-revision",
      revision,
    ],
    op: "session resume",
  });
  if (resumed.ok) session.state = "live";
};

/** The routine of an actor: active, its first slot a day after the run, so the soak alone fires it. @param {Soak} soak @param {Actor} actor @param {SoakProject} project */
const routineInput = (soak, actor, project) => ({
  commandId: `${soak.run}-${actor.node.name}-routine`,
  name: `Soak ${actor.node.name}`,
  schedule: {
    everyMinutes: 1440,
    startsAt: new Date(soak.clock.endsAt + 86_400_000).toISOString(),
  },
  template: {
    connectionId: actor.connectionId,
    executor: "codex-cli",
    model,
    projectId: project.id,
    prompt: soakPrompt({ delayMilliseconds: 0, label: `soak ${soak.run}` }),
  },
});

/** Runs the actor's routine now and books the Sessions its fires started. @param {Soak} soak @param {Actor} actor @param {Readonly<{ project: SoakProject; routineId: string }>} routine */
const runRoutine = async (soak, actor, { project, routineId }) => {
  await retire(soak, actor);
  const run = ["routine", "run", routineId, "--yes"];
  await call(soak, actor, {
    action: "routine",
    arguments_: run,
    op: "routine run",
  });
  const runs = await call(soak, actor, {
    action: "routine",
    arguments_: ["routine", "runs", routineId],
    op: "routine runs",
  });
  listOf(pick(runs.value, "items")).forEach((fire) => {
    const id = text(pick(fire, "sessionId"));
    if (id !== undefined) track(actor, { id, projectId: project.id });
  });
};

/** Creates the actor's routine once, then runs it. @param {Soak} soak @param {Actor} actor */
const routine = async (soak, actor) => {
  const [project] = actor.projects;
  if (project === undefined) return;
  const { routineId } = actor;
  if (routineId !== undefined) {
    await runRoutine(soak, actor, { project, routineId });
    return;
  }
  const created = await call(soak, actor, {
    action: "routine",
    arguments_: ["routine", "create", "--input-stdin", "--yes"],
    input: JSON.stringify(routineInput(soak, actor, project)),
    op: "routine create",
  });
  actor.routineId = text(pick(created.value, "routine", "id"));
};

/** Sends a turn to a live Session, queued or as a steer. @param {Soak} soak @param {Actor} actor @param {"now" | "queue"} mode */
const send = async (soak, actor, mode) => {
  const session = pickOne(actor.random, sessionsIn(actor, ["live"]));
  if (session === undefined) return;
  const holds = mode === "now" ? [2000, 8000, 20_000] : [0, 2000, 8000];
  const sent = await call(soak, actor, {
    action: mode === "now" ? "sendNow" : "sendQueue",
    arguments_: [
      "session",
      "turn",
      "send",
      "--session",
      session.id,
      "--prompt-stdin",
      `--${mode}`,
    ],
    ids: (value) => ({ turnId: text(pick(resultOf(value), "turnId")) }),
    input: nextPrompt(soak, actor, holds),
    op: `turn send ${mode}`,
    sessionId: session.id,
  });
  const turnId = text(pick(sent.value, "turnId"));
  if (turnId !== undefined) {
    noteTurn(soak, actor, { sessionId: session.id, turnId });
  }
};

/** Stops a live Session. @param {Soak} soak @param {Actor} actor */
const stop = async (soak, actor) => {
  const session = pickOne(actor.random, sessionsIn(actor, ["live"]));
  if (session === undefined) return;
  const target = { action: "stop", sessionId: session.id };
  const revision = await revisionOf(soak, actor, target);
  if (revision === undefined) return;
  excuseTurns(actor, session.id);
  const stopped = await call(soak, actor, {
    ...target,
    arguments_: [
      "session",
      "stop",
      session.id,
      "--expected-revision",
      revision,
    ],
    op: "session stop",
  });
  if (stopped.ok) session.state = "stopped";
};

/** @type {Readonly<Record<ActionName, (soak: Soak, actor: Actor) => Promise<void>>>} */
const actions = {
  archive: async (soak, actor) => {
    const states = /** @type {const} */ (["live", "stopped"]);
    const session = pickOne(actor.random, sessionsIn(actor, states));
    if (session !== undefined) {
      await archive(soak, actor, { action: "archive", session });
    }
  },
  create,
  events,
  fork,
  goal,
  interrupt,
  list,
  pr: pullRequest,
  queue,
  resume,
  routine,
  sendNow: (soak, actor) => send(soak, actor, "now"),
  sendQueue: (soak, actor) => send(soak, actor, "queue"),
  stop,
};

/** The actions that can run now, with their weights: one that needs a Session waits for one. @param {Actor} actor @returns {ReadonlyArray<readonly [ActionName, number]>} */
export const eligibleActions = (actor) => {
  const live = sessionsIn(actor, ["live"]).length > 0;
  const open = sessionsIn(actor, ["live", "stopped"]);
  const some = open.length > 0;
  const projects = actor.projects.length > 0;
  const github = actor.projects.filter(({ repository }) => repository);
  /** @type {Readonly<Record<ActionName, boolean>>} */
  const ready = {
    archive: some,
    create: projects,
    events: actor.sessions.size > 0,
    fork: some,
    goal: some,
    interrupt: live,
    list: projects,
    pr: open.some(({ projectId }) => github.some(({ id }) => id === projectId)),
    queue: live,
    resume: sessionsIn(actor, ["stopped"]).length > 0,
    routine: projects,
    sendNow: live,
    sendQueue: live,
    stop: live,
  };
  return Object.entries(actionWeights).flatMap(([name, weight]) =>
    ready[/** @type {ActionName} */ (name)]
      ? [/** @type {const} */ ([/** @type {ActionName} */ (name), weight])]
      : [],
  );
};

/** Loads a page and answers its HTTP status, 0 when nothing answers. @param {string} url */
const pageStatus = (url) =>
  globalThis
    .fetch(url, { signal: globalThis.AbortSignal.timeout(15_000) })
    .then(async (response) => {
      await response.arrayBuffer();
      return response.status;
    })
    .catch(() => 0);

/** Pairs a panel operator, as a web client that signs in does, and loads the panel page without its one-time code, which the soak never keeps. @param {Soak} soak @param {Actor} actor */
const openPanel = async (soak, actor) => {
  const opened = await call(soak, actor, {
    action: "panel",
    arguments_: ["panel", "open", "--yes"],
    op: "panel open",
  });
  const url = text(pick(opened.value, "url"))?.split("#")[0];
  if (url === undefined) return;
  const begun = performance.now();
  const status = await pageStatus(url);
  const planned = soak.faultActive.has(actor.node.name);
  log(soak, actor, {
    action: "panel",
    code: status === 200 ? undefined : `http_${String(status)}`,
    exit: status === 200 ? 0 : 1,
    ms: Math.round(performance.now() - begun),
    node: actor.node.name,
    op: "panel page",
    outcome: status === 200 ? "ok" : classify({ exit: 1, planned }),
    t: new Date().toISOString(),
  });
};

/** One step of an actor: the panel when due, else a weighted action. A harness error raises an alert and the run goes on. @param {Soak} soak @param {Actor} actor */
const step = async (soak, actor) => {
  try {
    if (Date.now() >= actor.nextPanelAt) {
      const jitter = 0.8 + 0.4 * actor.random();
      actor.nextPanelAt = Date.now() + panelEveryMilliseconds * jitter;
      await openPanel(soak, actor);
      return;
    }
    const name = weightedChoice(actor.random, eligibleActions(actor));
    if (name !== undefined) await actions[name](soak, actor);
  } catch (error) {
    const node = actor.node.name;
    raise(soak, {
      kind: "harness",
      message: messageOf(error),
      node,
      severity: "error",
    });
  }
};

/** An actor's loop: one step per pace, jittered by a fifth, while no fault holds its Node. @param {Soak} soak @param {Actor} actor @returns {Promise<void>} */
const runActor = async (soak, actor) => {
  if (soak.halt.aborted || Date.now() >= soak.clock.endsAt) return;
  if (actor.paused) {
    await rest(500, soak.halt);
    return runActor(soak, actor);
  }
  const begun = Date.now();
  actor.busy = step(soak, actor);
  await actor.busy;
  const pace = soak.input.options.pace * 1000 * (0.8 + 0.4 * actor.random());
  await rest(pace - (Date.now() - begun), soak.halt);
  return runActor(soak, actor);
};

/* ---- Faults. ---- */

/** A process's start time and command line, or undefined once the process exits. @param {number} pid */
const processIdentity = async (pid) => {
  const [started, command] = await Promise.all([
    output("ps", ["-p", String(pid), "-o", "lstart="]),
    output("ps", ["-p", String(pid), "-o", "command="]),
  ]);
  return started === undefined || command === undefined
    ? undefined
    : {
        command: command.trim(),
        started: started.trim().replaceAll(/\s+/gu, " "),
      };
};

/** The Node's pid from its descriptor, with the start time the soak pins it by. @param {Soak} soak @param {Actor} actor */
const pinNode = async (soak, actor) => {
  const state = nodeState(labDirectories(actor.node, soak.input.lab).runtime);
  const pid = state.state === "running" ? state.pid : undefined;
  const identity = pid === undefined ? undefined : await processIdentity(pid);
  actor.started = identity?.started;
  return pid;
};

/** Starts a Node the soak stopped or found down and waits until `node status` says ready; returns the new pid and the time it took. @param {Soak} soak @param {Actor} actor */
const startAndWait = async (soak, actor) => {
  const begun = performance.now();
  await soak.input.host.start(actor.node);
  const pid = await pinNode(soak, actor);
  if (pid !== undefined) soak.plannedPids.add(pid);
  const status = {
    action: "fault",
    arguments_: ["node", "status"],
    op: "node status",
  };
  const ready = await until(async () => {
    const answered = await call(soak, actor, status);
    return pick(answered.raw, "result", "lifecycle") === "ready";
  }, readyMilliseconds);
  const took = Math.round(performance.now() - begun);
  return { pid, readyMilliseconds: ready ? took : undefined };
};

/** Kills a Node with SIGKILL once its pid still runs this lab Node, by command line and the start time the soak pinned. @param {Actor} actor @param {number} pid */
const killNode = async (actor, pid) => {
  const now = await processIdentity(pid);
  const same =
    now !== undefined &&
    isLabNodeCommand(now.command, actor.node.profile) &&
    (actor.started === undefined || actor.started === now.started);
  if (!same) {
    throw new Error(
      `pid ${String(pid)} no longer runs Lab Node ${actor.node.name}; nothing was killed.`,
    );
  }
  process.kill(pid, "SIGKILL");
  if (!(await until(() => !processIsAlive(pid), 60_000))) {
    throw new Error(
      `Lab Node ${actor.node.name} (pid ${String(pid)}) did not exit within 60 s of SIGKILL.`,
    );
  }
};

/** Stops a Node: through the lab's own stop, which checks the process through the SDK, for a graceful restart, or with SIGKILL for a crash. @param {Soak} soak @param {Actor} actor @param {"SIGKILL" | "SIGTERM"} signal */
const signalNode = async (soak, actor, signal) => {
  const state = nodeState(labDirectories(actor.node, soak.input.lab).runtime);
  if (state.state !== "running") return { exitMilliseconds: 0, pid: undefined };
  const begun = performance.now();
  soak.formerRoots.add(state.pid);
  await (signal === "SIGKILL"
    ? killNode(actor, state.pid)
    : soak.input.host.stop(actor.node));
  return {
    exitMilliseconds: Math.round(performance.now() - begun),
    pid: state.pid,
  };
};

/** Waits for the actor's first own success after a fault, up to a bound or the end of the run; answers the time since `since`. @param {Soak} soak @param {Actor} actor @param {number} since @returns {Promise<number | undefined>} */
const firstSuccess = async (soak, actor, since) => {
  const success = new Promise((resolvePromise) => {
    actor.recovery = { resolve: resolvePromise, since };
  });
  const bound = rest(recoveryWaitMilliseconds, soak.halt);
  const waited = await Promise.race([success, bound]);
  actor.recovery = undefined;
  return typeof waited === "number" ? Math.round(waited) : undefined;
};

/** Raises what a fault's recovery lacks: a ready Node, or a success of the actor's own while the run went on. @param {Soak} soak @param {string} node @param {Readonly<{ firstSuccessMilliseconds?: number | undefined; readyMilliseconds?: number | undefined }>} recovered */
const raiseRecovery = (soak, node, recovered) => {
  const runEnded = soak.halt.aborted;
  recoveryAlerts({ ...recovered, runEnded }).forEach((finding) => {
    raise(soak, { ...finding, node, ...recovered });
  });
};

/** Pauses a Node's actor, excuses its open turns and marks its fault window while the work runs. @template T @param {Soak} soak @param {Actor} actor @param {() => Promise<T>} work */
const holding = async (soak, actor, work) => {
  actor.paused = true;
  await actor.busy;
  excuseTurns(actor);
  soak.faultActive.add(actor.node.name);
  try {
    return await work();
  } finally {
    soak.faultActive.delete(actor.node.name);
    actor.paused = false;
  }
};

/** Pauses every actor and marks every fault window while the work runs, as the update build does: the CLI and Node files change under them. @template T @param {Soak} soak @param {() => Promise<T>} work */
const holdingAll = async (soak, work) => {
  soak.actors.forEach((actor) => {
    actor.paused = true;
  });
  await Promise.all(
    soak.actors.map(({ busy, exclusive }) => Promise.all([busy, exclusive])),
  );
  soak.actors.forEach(({ node }) => soak.faultActive.add(node.name));
  try {
    return await work();
  } finally {
    soak.actors.forEach((actor) => {
      soak.faultActive.delete(actor.node.name);
      actor.paused = false;
    });
  }
};

/** Sends a steer the gateway holds a minute, for the kill to meet. @param {Soak} soak @param {Actor} actor @param {TrackedSession} session */
const steerLong = async (soak, actor, session) => {
  const sent = await call(soak, actor, {
    action: "fault",
    arguments_: words(
      `session turn send --session ${session.id} --prompt-stdin --now`,
    ),
    input: soakPrompt({
      delayMilliseconds: 60_000,
      label: `soak ${soak.run} kill`,
    }),
    op: "turn send now",
    sessionId: session.id,
  });
  const turnId = text(pick(sent.value, "turnId"));
  if (turnId !== undefined) {
    noteTurn(soak, actor, { sessionId: session.id, turnId });
  }
  return turnId;
};

/** A turn kept running for the kill: a steer the gateway holds a minute, on a live Session or a new one. @param {Soak} soak @param {Actor} actor */
const longTurn = async (soak, actor) => {
  const [session] = sessionsIn(actor, ["live"]);
  if (session === undefined) {
    await create(soak, actor);
    const created = soak.records.findLast(
      ({ node, op }) => node === actor.node.name && op === "session create",
    );
    return { sessionId: created?.sessionId, turnId: created?.turnId };
  }
  return {
    sessionId: session.id,
    turnId: await steerLong(soak, actor, session),
  };
};

/** The state a turn reached after its Node came back. @param {Soak} soak @param {Actor} actor @param {Readonly<{ sessionId?: string | undefined; turnId?: string | undefined }>} turn */
const turnAfter = async (soak, actor, { sessionId, turnId }) => {
  if (turnId === undefined) return { sessionId, turnId };
  const shown = await call(soak, actor, {
    action: "fault",
    arguments_: ["session", "turn", "show", turnId],
    op: "turn show",
    sessionId,
  });
  return {
    sessionId,
    stateAfter: text(pick(shown.value, "turn", "state")),
    turnId,
  };
};

/** Restarts (SIGTERM) or kills (SIGKILL, during a turn) one Node, starts it again, and measures how it recovers. @param {Soak} soak @param {Actor} actor @param {"kill" | "restart"} kind */
const restartNode = async (soak, actor, kind) => {
  const turn = kind === "kill" ? await longTurn(soak, actor) : undefined;
  if (turn !== undefined) await rest(3000, soak.halt);
  const measured = await exclusively(actor, () =>
    holding(soak, actor, async () => {
      const begun = performance.now();
      const signal = kind === "kill" ? "SIGKILL" : "SIGTERM";
      const stopped = await signalNode(soak, actor, signal);
      return { begun, started: await startAndWait(soak, actor), stopped };
    }),
  );
  const { begun, started, stopped } = measured;
  const recovered = {
    exitMilliseconds: stopped.exitMilliseconds,
    firstSuccessMilliseconds: await firstSuccess(soak, actor, begun),
    newPid: started.pid,
    oldPid: stopped.pid,
    readyMilliseconds: started.readyMilliseconds,
    ...(turn === undefined ? {} : { turn: await turnAfter(soak, actor, turn) }),
  };
  raiseRecovery(soak, actor.node.name, recovered);
  return recovered;
};

/** Builds the Node with the lab's own build, without blocking the gateway, into build.log; answers the exit code. @param {Soak} soak @returns {Promise<number>} */
const buildNode = (soak) =>
  new Promise((resolvePromise) => {
    const { arguments_, command } = nodeBuildCommand(soak.input.root);
    const logFile = join(soak.directory, "build.log");
    const descriptor = openSync(logFile, leafFlags(true), 0o600);
    const child = spawn("nice", ["-n", "10", command, ...arguments_], {
      cwd: soak.input.root,
      stdio: ["ignore", descriptor, descriptor],
    });
    const done = (/** @type {number} */ code) => {
      closeSync(descriptor);
      resolvePromise(code);
    };
    child.once("error", () => {
      done(1);
    });
    child.once("exit", (code) => {
      done(code ?? 1);
    });
  });

/** An update: rebuild the Node while every actor waits, then restart every Node, one after the other. A failed build ends the fault schedule. @param {Soak} soak @param {Fault} fault */
const update = async (soak, fault) => {
  const t = new Date().toISOString();
  const begun = performance.now();
  const exit = await holdingAll(soak, () => buildNode(soak));
  const buildMilliseconds = Math.round(performance.now() - begun);
  const base = { buildMilliseconds, kind: "update", minute: fault.minute, t };
  if (exit !== 0) {
    const message = `update: the Node build exited ${String(exit)}; see build.log. No Node restarted, and no later fault runs.`;
    raise(soak, { kind: "harness", message, node: "*", severity: "error" });
    append(soak, "faults.ndjson", { ...base, exit });
    soak.faultsHalted.value = true;
    return;
  }
  await inTurn(soak.actors, async (actor) => {
    const recovered = await restartNode(soak, actor, "restart");
    append(soak, "faults.ndjson", {
      ...base,
      node: actor.node.name,
      ...recovered,
    });
  });
};

/** Runs one scheduled fault and writes its line to faults.ndjson. @param {Soak} soak @param {Fault} fault */
const runFault = async (soak, fault) => {
  if (fault.kind === "update") {
    await update(soak, fault);
    return;
  }
  const t = new Date().toISOString();
  const actor = soak.actors.find(({ node }) => node.name === fault.node);
  if (actor === undefined) {
    append(soak, "faults.ndjson", { ...fault, skipped: "no such Node", t });
    return;
  }
  const recovered = await restartNode(soak, actor, fault.kind);
  append(soak, "faults.ndjson", { ...fault, t, ...recovered });
};

/** Runs the fault schedule on the load's clock; a fault that throws raises an alert and the schedule goes on. @param {Soak} soak */
const runFaults = (soak) =>
  inTurn(soak.input.options.faults, async (fault) => {
    const due = soak.clock.loadStartedAt + fault.minute * 60_000;
    await rest(due - Date.now(), soak.halt);
    if (soak.halt.aborted) return;
    if (soak.faultsHalted.value) {
      const skipped = "an earlier update build failed";
      append(soak, "faults.ndjson", {
        ...fault,
        skipped,
        t: new Date().toISOString(),
      });
      return;
    }
    await runFault(soak, fault).catch((/** @type {unknown} */ error) => {
      const message = `fault ${fault.kind}@${String(fault.minute)}: ${messageOf(error)}`;
      raise(soak, {
        kind: "harness",
        message,
        node: fault.node ?? "*",
        severity: "error",
      });
    });
  });

/** Brings back a Node that went down outside any fault, as a recorded recovery, so the soak goes on. @param {Soak} soak @param {Actor} actor */
const recoverCrash = async (soak, actor) => {
  const t = new Date().toISOString();
  const { begun, started } = await holding(soak, actor, async () => ({
    begun: performance.now(),
    started: await startAndWait(soak, actor),
  }));
  const recovered = {
    firstSuccessMilliseconds: await firstSuccess(soak, actor, begun),
    newPid: started.pid,
    readyMilliseconds: started.readyMilliseconds,
  };
  raiseRecovery(soak, actor.node.name, recovered);
  const node = actor.node.name;
  append(soak, "faults.ndjson", {
    kind: "crash-recovery",
    node,
    t,
    ...recovered,
  });
};

/* ---- Health. ---- */

/** The process table and every command line, read without blocking. @returns {Promise<HostTable>} */
const readHost = async () => {
  const [table, commands] = await Promise.all([
    output("ps", ["-axo", "pid=,ppid=,rss=,time=,lstart="]),
    output("ps", ["-axo", "pid=,ppid=,command="]),
  ]);
  return {
    at: performance.now(),
    commands: parseCommands(commands ?? ""),
    rows: table === undefined ? [] : parseProcesses(table),
  };
};

/** The git worktrees of the actor's Projects, each main checkout included. @param {Actor} actor */
const worktreesOf = async (actor) => {
  const counts = await Promise.all(
    actor.projects.map(async ({ path }) => {
      const listed = await output("git", [
        "-C",
        path,
        "worktree",
        "list",
        "--porcelain",
      ]);
      return (listed ?? "")
        .split("\n")
        .filter((line) => line.startsWith("worktree ")).length;
    }),
  );
  return counts.reduce((sum, count) => sum + count, 0);
};

/** A Node's memory and its CPU share between the snapshots of two samples. @param {Actor} actor @param {Readonly<{ host: HostTable; pid: number }>} table */
const processUse = (actor, { host, pid }) => {
  const row = host.rows.find((candidate) => candidate.pid === pid);
  const now = host.at;
  const last = actor.cpu;
  const used =
    row === undefined || last === undefined
      ? undefined
      : row.cpuMilliseconds - last.milliseconds;
  actor.cpu =
    row === undefined
      ? undefined
      : { at: now, milliseconds: row.cpuMilliseconds };
  return {
    cpuPercent:
      used === undefined || last === undefined
        ? undefined
        : Math.round((used / (now - last.at)) * 1000) / 10,
    rssBytes: row?.rssBytes,
  };
};

/** Notes a change of a Node's process: planned by a fault, else a crash, which the soak recovers. @param {Soak} soak @param {Actor} actor @param {number | undefined} pid */
const noteProcess = async (soak, actor, pid) => {
  const previousPid = actor.pid;
  const change = classifyExit({
    pid,
    plannedPids: soak.plannedPids,
    previousPid,
  });
  if (change === "same") return;
  if (previousPid !== undefined) {
    const severity = change === "planned" ? "info" : "error";
    const detail = { newPid: pid, planned: change === "planned", previousPid };
    raise(soak, {
      kind: "node-exit",
      node: actor.node.name,
      severity,
      ...detail,
    });
  }
  actor.history = [];
  actor.cpu = undefined;
  actor.pid = pid;
  if (pid === undefined) await recoverCrash(soak, actor);
  else if (change === "crash") await pinNode(soak, actor);
};

/** What `node status` says about the Node's storage and admission. @param {unknown} raw */
const statusFields = (raw) => {
  const at = (/** @type {ReadonlyArray<string>} */ ...keys) =>
    pick(raw, "result", ...keys);
  return {
    eventsExcessBytes: at("storage", "events", "excessBytes"),
    integrity: at("storage", "integrity"),
    journalMode: at("storage", "journalMode"),
    lifecycle: at("lifecycle"),
    pressure: at("processResources", "pressure"),
    usedTrees: at("processResources", "admission", "usedTrees"),
  };
};

/** A process's threads (`ps -M` on macOS, `-L` on Linux) and open files (`lsof`). @param {number} pid */
const threadsAndFiles = async (pid) => {
  const threadFlag = process.platform === "darwin" ? "-M" : "-L";
  const [threads, fds] = await Promise.all([
    output("ps", [threadFlag, "-p", String(pid)]).then(rowsAfterHeader),
    output("lsof", words(`-n -P -p ${String(pid)}`)).then(rowsAfterHeader),
  ]);
  return { fds, threads };
};

/** Reads one Node's process, files, status and Sessions. @param {Soak} soak @param {Actor} actor @param {Readonly<{ host: HostTable; pid: number }>} at */
const readings = async (soak, actor, { host, pid }) => {
  const directories = labDirectories(actor.node, soak.input.lab);
  const database = join(directories.state, "maia.sqlite");
  const status = { action: "sample", arguments_: words("node status") };
  const [counts, answered, worktrees] = await Promise.all([
    threadsAndFiles(pid),
    call(soak, actor, { ...status, op: "node status" }),
    worktreesOf(actor),
  ]);
  await inTurn(actor.projects, (project) =>
    listSessions(soak, actor, { action: "sample", project }),
  );
  return {
    dbBytes: sizeOf(database),
    descendants: descendantPids(host.rows, [pid]).length,
    ...counts,
    pid,
    ...processUse(actor, { host, pid }),
    runtimeEntries: entriesOf(directories.runtime),
    shmBytes: sizeOf(`${database}-shm`),
    status: statusFields(answered.raw),
    tempEntries: entriesOf(profileTemporaryDirectory(directories)),
    walBytes: sizeOf(`${database}-wal`),
    worktrees,
  };
};

/** Reads the state of each open turn, oldest first and at most 20 a round, and books it; a turn still open once the soak archived its Session goes to turns.ndjson with the state it kept, and the soak stops reading it. @param {Soak} soak @param {Actor} actor */
const settleTurns = (soak, actor) =>
  inTurn([...actor.turns].slice(0, 20), async ([turnId, turn]) => {
    const { sessionId } = turn;
    const shown = await call(soak, actor, {
      action: "sample",
      arguments_: ["session", "turn", "show", turnId],
      op: "turn show",
      sessionId,
    });
    const state =
      shown.code === "resource_not_found"
        ? "gone"
        : text(pick(shown.value, "turn", "state"));
    if (state === undefined) return;
    const archived = actor.sessions.get(sessionId)?.state === "archived";
    const left = archived && turnEnding({ ...turn, state }) === "open";
    if (left) endTurn(soak, actor, { ...turn, state: `left-${state}`, turnId });
    else noteTurn(soak, actor, { sessionId, state, turnId });
  });

/** Raises each turn of a live Session that has waited or run past the stuck threshold since the soak first saw it, once. @param {Soak} soak @param {Actor} actor */
const raiseStuck = (soak, actor) => {
  const threshold = soak.input.options.stuckMinutes * 60_000;
  const check = { now: Date.now(), thresholdMilliseconds: threshold };
  const live = [...actor.turns].filter(
    ([, { sessionId }]) => actor.sessions.get(sessionId)?.state === "live",
  );
  const stuck = stuckTurns(new Map(live), check);
  stuck.forEach((turn) => {
    const alert = { kind: "stuck-turn", node: actor.node.name, ...turn };
    const once = { actor, key: `stuck:${turn.turnId}` };
    raiseOnce(soak, once, { ...alert, severity: "warn" });
  });
  return stuck.map(({ turnId }) => turnId);
};

/** The worktrees the run's coding Sessions on a Node may hold now. @param {Actor} actor */
const allowanceOf = (actor) =>
  allowedWorktrees({
    coding: [...actor.sessions.values()].filter(({ coding }) => coding),
    inFlight: actor.inFlight,
    now: Date.now(),
  });

/** Raises each metric that grows across the window or across the whole segment since the Node's process last changed, once per process. @param {Soak} soak @param {Actor} actor @param {number} pid */
const raiseRising = (soak, actor, pid) => {
  const samples = soak.input.options.growthSamples;
  const fewest = samples * 2;
  [
    ...growthFindings(actor.history, { samples }).map((growth) => ({
      kind: "growth",
      ...growth,
    })),
    ...segmentGrowth(actor.history, { fewest }).map((growth) => ({
      kind: "slow-growth",
      ...growth,
    })),
  ].forEach((growth) => {
    const key = `${growth.kind}:${String(pid)}:${growth.metric}`;
    raiseOnce(
      soak,
      { actor, key },
      { node: actor.node.name, severity: "warn", ...growth },
    );
  });
};

/** Raises growing metrics and worktrees beyond what the Node may keep. @param {Soak} soak @param {Actor} actor @param {Readonly<{ pid: number; worktrees: number }>} sample */
const raiseGrowth = (soak, actor, { pid, worktrees }) => {
  const node = actor.node.name;
  raiseRising(soak, actor, pid);
  const excess = excessWorktrees({
    allowed: allowanceOf(actor),
    baseline: actor.baseline.worktrees,
    count: worktrees,
  });
  if (excess === 0) return;
  const once = { actor, key: `worktrees:${String(worktrees)}` };
  const alert = { excess, kind: "worktree-leak", node, worktrees };
  raiseOnce(soak, once, { ...alert, severity: "warn" });
};

/** Remembers every process below a Node, to find the ones that outlive it. @param {Soak} soak @param {Readonly<{ pid: number; rows: ReadonlyArray<ProcessRow> }>} table */
const noteBelow = (soak, { pid, rows }) => {
  const below = new Set(descendantPids(rows, [pid]));
  rows
    .filter((row) => below.has(row.pid))
    .forEach((row) => soak.seenBelow.add(identityOf(row)));
};

/** The statistics of a Node's own calls since the last round, without the sampler's, and its event gaps so far. @param {Soak} soak @param {Readonly<{ node: string; since: number }>} window */
const windowOf = (soak, { node, since }) => ({
  actions: actionStats(
    soak.records.filter(
      (record) =>
        record.node === node &&
        !ownActions.has(record.action) &&
        Date.parse(record.t) >= since,
    ),
  ),
  gaps: soak.gaps.filter((gap) => gap.node === node).length,
  node,
  t: new Date().toISOString(),
});

/** One health sample of one Node, on a process table read for it, unless a fault holds it (the update build holds every Node). @param {Soak} soak @param {Actor} actor @param {number} since */
const sampleNode = async (soak, actor, since) => {
  if (soak.faultActive.has(actor.node.name)) return;
  const state = nodeState(labDirectories(actor.node, soak.input.lab).runtime);
  const running = state.state === "running" ? state.pid : undefined;
  await noteProcess(soak, actor, running);
  const node = actor.node.name;
  const { baseline, history, pid, turnEnds } = actor;
  if (pid === undefined) return;
  const host = await readHost();
  noteBelow(soak, { pid, rows: host.rows });
  const read = await readings(soak, actor, { host, pid });
  await settleTurns(soak, actor);
  const sample = {
    ...windowOf(soak, { node, since }),
    ...read,
    turnEnds: { ...turnEnds },
    worktreeAllowance: baseline.worktrees + allowanceOf(actor),
  };
  history.push(sample);
  const stuck = raiseStuck(soak, actor);
  raiseGrowth(soak, actor, { pid, worktrees: sample.worktrees });
  append(soak, "health.ndjson", { ...sample, stuck });
  soak.samples.push(sample);
};

/** The Nodes running now and those the soak stopped: roots, never suspects. @param {Soak} soak */
const rootsOf = (soak) => [
  ...soak.actors.flatMap(({ node }) => {
    const state = nodeState(labDirectories(node, soak.input.lab).runtime);
    return state.state === "running" ? [state.pid] : [];
  }),
  ...soak.formerRoots,
];

/** The processes that look orphaned on one process table, each under a key: those that outlived their Node, and those the init process adopted from the lab's paths. @param {Soak} soak @param {HostTable} host @returns {ReadonlyMap<string, Readonly<Record<string, unknown>>>} */
const suspectsOf = (soak, host) => {
  const roots = rootsOf(soak);
  const alive = new Set(host.rows.map((row) => identityOf(row)));
  [...soak.seenBelow]
    .filter((identity) => !alive.has(identity))
    .forEach((identity) => soak.seenBelow.delete(identity));
  const { root } = soak.input;
  const markers = [labRoot(root), join(root, "services", "node", "dist")];
  const strays = strayProcesses(host.commands, { markers, nodes: roots });
  const shown = (/** @type {string} */ command) =>
    withoutHome(command.replaceAll(root, "<checkout>")).slice(0, 200);
  /** @type {Array<[string, Readonly<Record<string, unknown>>]>} */
  const entries = [
    ...orphansOf(host.rows, soak.seenBelow, roots).map(
      (identity) =>
        /** @type {[string, Readonly<Record<string, unknown>>]} */ ([
          `orphan:${identity}`,
          { identity },
        ]),
    ),
    ...strays.map(
      ({ command, pid }) =>
        /** @type {[string, Readonly<Record<string, unknown>>]} */ ([
          `stray:${String(pid)}:${command}`,
          { command: shown(command), pid },
        ]),
    ),
  ];
  return new Map(entries);
};

/** Raises an orphan that two rounds in a row found, once: a process a Node reaps between rounds is no orphan. @param {Soak} soak @param {HostTable} host */
const sampleOrphans = (soak, host) => {
  const [first] = soak.actors;
  if (first === undefined) return;
  const suspects = suspectsOf(soak, host);
  const confirmed = confirmedSuspects(soak.suspects, [...suspects.keys()]);
  soak.suspects.clear();
  [...suspects.keys()].forEach((key) => soak.suspects.add(key));
  confirmed.forEach((key) => {
    const detail = suspects.get(key) ?? {};
    raiseOnce(
      soak,
      { actor: first, key },
      { kind: "orphan", node: "*", severity: "error", ...detail },
    );
  });
};

/** One sampling round over every Node, then the orphan checks across them on a fresh process table. @param {Soak} soak @param {number} since */
const sampleAll = async (soak, since) => {
  await inTurn(soak.actors, (actor) =>
    exclusively(actor, () => sampleNode(soak, actor, since)),
  );
  sampleOrphans(soak, await readHost());
};

/** Samples every Node at the interval until the run ends; a failed round raises an alert. @param {Soak} soak @param {number} interval @returns {Promise<void>} */
const runSampler = async (soak, interval) => {
  if (soak.halt.aborted || Date.now() >= soak.clock.endsAt) return;
  const since = Date.now();
  await rest(interval, soak.halt);
  await sampleAll(soak, since).catch((/** @type {unknown} */ error) => {
    raise(soak, {
      kind: "harness",
      message: `sample: ${messageOf(error)}`,
      node: "*",
      severity: "error",
    });
  });
  return runSampler(soak, interval);
};

/* ---- Setup. ---- */

/** Registers a Project given by path under a command ID of its Node and path, so a later run replays it. @param {Cli} cli @param {LabNode} node @param {string} path */
const registerProject = (cli, node, path) => {
  const digest = createHash("sha256").update(path).digest("hex").slice(0, 16);
  const registered = cli(node, [
    "project",
    "register",
    path,
    "--name",
    basename(path),
    "--command-id",
    `soak-project-${node.profile}-${digest}`,
  ]);
  const id = text(pick(resultOf(registered.value), "projectId"));
  if (id === undefined) {
    throw new Error(
      `Lab Node ${node.name}: project register of a --project path ${failure(registered)}. A path registered on this Node another way refuses; register it on lab Nodes only through the soak.`,
    );
  }
  return id;
};

/** The GitHub repository of a Project's origin, read once at setup. @param {string} path */
const originRepository = (path) => {
  const remote = runRepositoryGit({
    arguments: ["remote", "get-url", "origin"],
    cwd: path,
  });
  return remote.status === 0 ? githubRepository(remote.stdout) : undefined;
};

/** Grants the offline Connection to a Project; a grant that exists already does as well. @param {Cli} cli @param {LabNode} node @param {string} projectId */
const grantConnection = (cli, node, projectId) => {
  const granted = cli(node, [
    "connection",
    "grant",
    "set",
    connectionName,
    "--project",
    projectId,
    "--yes",
    "--command-id",
    `soak-grant-${node.profile}-${projectId}`,
  ]);
  if (
    granted.status !== 0 &&
    pick(granted.value, "error", "code") !== "storage_conflict"
  ) {
    throw new Error(
      `Lab Node ${node.name}: connection grant ${failure(granted)}`,
    );
  }
};

/** The Session cap when neither the Node nor the Connection reports one: the Node's default for an account. */
const fallbackCap = 2;

/** The Node's Session cap: the smallest of its admission caps and the Connection's. @param {Cli} cli @param {LabNode} node */
const capOf = (cli, node) => {
  const status = pick(
    cli(node, ["node", "status"]).value,
    "result",
    "admissionCaps",
  );
  const connection = pick(
    resultOf(cli(node, ["connection", "show", connectionName]).value),
    "connection",
  );
  const caps = [
    pick(status, "maximumActiveSessions"),
    pick(status, "defaultAccountSessions"),
    pick(connection, "maxConcurrentSessions"),
  ].filter((value) => typeof value === "number");
  return {
    cap: caps.length === 0 ? fallbackCap : Math.max(1, Math.min(...caps)),
    connectionId: text(pick(connection, "connectionId")) ?? connectionName,
  };
};

/** Readies one Node while the gateway is idle: the Connection, the Codex approval, the fixture and the given Projects, each granted. @param {SoakInput} input @param {LabNode} node @param {string} gatewayUrl */
const projectsOf = (input, node, gatewayUrl) => {
  const { cliSync, options, root } = input;
  const { projectId } = prepareNode({ cli: cliSync, gatewayUrl, node, root });
  const projects = [
    { id: projectId, path: join(labRoot(root), node.name, "fixture") },
    ...options.projects.map((given) => {
      const path = resolve(projectPathOf(given, node.name));
      return {
        id: registerProject(cliSync, node, path),
        path,
        repository: originRepository(path),
      };
    }),
  ];
  projects.forEach(({ id }) => {
    grantConnection(cliSync, node, id);
  });
  return projects;
};

/** A new actor for one Node, its books empty. @param {SoakInput} input @param {Readonly<{ gatewayUrl: string; index: number; node: LabNode }>} slot @returns {Actor} */
const newActor = (input, { gatewayUrl, index, node }) => ({
  baseline: { descendants: new Set(), tempEntries: 0, worktrees: 0 },
  busy: Promise.resolve(),
  ...capOf(input.cliSync, node),
  ended: new Set(),
  exclusive: Promise.resolve(),
  history: [],
  inFlight: 0,
  nextPanelAt: Date.now() + 60_000 * (index + 1),
  node,
  noticed: new Set(),
  ordinal: 0,
  paused: false,
  projects: projectsOf(input, node, gatewayUrl),
  random: seededRandom(input.options.seed + index),
  sessions: new Map(),
  turnEnds: {},
  turns: new Map(),
});

/** Raises `max_load_per_cpu` on each Node when asked and restarts the Nodes whose setting changed, before any load, since the Node reads it at start. @param {Soak} soak */
const applyLoadLimit = async (soak) => {
  const { maxLoadPerCpu } = soak.input.options;
  if (maxLoadPerCpu === undefined) return [];
  const changed = soak.actors.filter(({ node }) =>
    writeNodeSetting(node.maiaHome, "max_load_per_cpu", String(maxLoadPerCpu)),
  );
  await inTurn(changed, async (actor) => {
    await signalNode(soak, actor, "SIGTERM");
    await startAndWait(soak, actor);
  });
  return changed.map(({ node }) => node.name);
};

/** What a Node looks like before load or after cleanup: the processes below it, its Projects' worktrees and its Session temporary folders. @param {Soak} soak @param {Actor} actor @param {ReadonlyArray<ProcessRow>} rows */
const baselineOf = async (soak, actor, rows) => {
  const directories = labDirectories(actor.node, soak.input.lab);
  const state = nodeState(directories.runtime);
  const below =
    state.state === "running" ? descendantPids(rows, [state.pid]) : [];
  return {
    descendants: new Set(
      rows
        .filter(({ pid }) => below.includes(pid))
        .map((row) => identityOf(row)),
    ),
    tempEntries: entriesOf(profileTemporaryDirectory(directories)),
    worktrees: await worktreesOf(actor),
  };
};

/* ---- Cleanup. ---- */

/** Archives every Session this run created on a Node, stopped first, and disables its routine; a Session that stays up goes on the unresolved list. @param {Soak} soak @param {Actor} actor */
const cleanUpNode = async (soak, actor) => {
  await inTurn(actor.projects, (project) =>
    listSessions(soak, actor, { action: "cleanup", project }),
  );
  const where = `on Lab Node ${actor.node.name}`;
  await inTurn(sessionsIn(actor, ["live", "stopped"]), async (session) => {
    excuseTurns(actor, session.id);
    const cli = soak.input.cli;
    if (!(await stopSession({ cli, node: actor.node }, session.id))) {
      soak.unresolved.push(`Session ${session.id} ${where} may still run.`);
      return;
    }
    if (!(await archive(soak, actor, { action: "cleanup", session }))) {
      soak.unresolved.push(`Session ${session.id} ${where} was not archived.`);
    }
  });
  if (actor.routineId === undefined) return;
  const disable = ["routine", "disable", actor.routineId, "--yes"];
  await call(soak, actor, {
    action: "cleanup",
    arguments_: disable,
    op: "routine disable",
  });
};

/** @param {Leftovers} left */
const hasLeftovers = (left) =>
  left.processes.length > 0 || left.tempEntries > 0 || left.worktrees > 0;

/** What one Node holds beyond its baseline now. @param {Soak} soak @param {Actor} actor @param {ReadonlyArray<ProcessRow>} rows @returns {Promise<Leftovers>} */
const leftOn = async (soak, actor, rows) => {
  const now = await baselineOf(soak, actor, rows);
  const worktrees = excessWorktrees({
    allowed: allowanceOf(actor),
    baseline: actor.baseline.worktrees,
    count: now.worktrees,
  });
  return { ...leftoversOf(actor.baseline, now), worktrees };
};

/** Waits for each Node to come back to its baseline, then raises what remains. @param {Soak} soak */
const settleLeftovers = async (soak) => {
  /** @type {Record<string, Leftovers>} */
  const found = {};
  await until(async () => {
    const { rows } = await readHost();
    const lefts = await Promise.all(
      soak.actors.map((actor) => leftOn(soak, actor, rows)),
    );
    soak.actors.forEach(({ node }, index) => {
      found[node.name] = lefts[index] ?? {
        processes: [],
        tempEntries: 0,
        worktrees: 0,
      };
    });
    return !Object.values(found).some((left) => hasLeftovers(left));
  }, settleMilliseconds);
  Object.entries(found).forEach(([node, left]) => {
    if (hasLeftovers(left))
      raise(soak, { kind: "leftover", node, severity: "error", ...left });
  });
  return found;
};

/* ---- Summary. ---- */

/** First, last and peak of a metric. @param {ReadonlyArray<Readonly<Record<string, unknown>>>} samples @param {(sample: Readonly<Record<string, unknown>>) => unknown} read */
const span = (samples, read) => {
  const values = samples
    .map((sample) => read(sample))
    .filter((value) => typeof value === "number");
  return values.length === 0
    ? undefined
    : {
        first: values[0] ?? 0,
        last: values.at(-1) ?? 0,
        peak: Math.max(...values),
      };
};

/** The outcomes of each action. @param {ReadonlyArray<ActionRecord>} records */
const outcomesByAction = (records) =>
  Object.fromEntries(
    Object.entries(Object.groupBy(records, ({ action }) => action)).map(
      ([name, group]) => [
        name,
        tally((group ?? []).map(({ outcome }) => outcome)),
      ],
    ),
  );

/** One Node's numbers. @param {Soak} soak @param {LabNode} node @returns {NodeSummary} */
const nodeSummary = (soak, node) => {
  const samples = soak.samples.filter((sample) => sample.node === node.name);
  const records = soak.records.filter((record) => record.node === node.name);
  const own = records.filter(({ action }) => !ownActions.has(action));
  return {
    actions: actionStats(own),
    alerts: tally(
      soak.alerts
        .filter((alert) => alert.node === node.name)
        .map(({ kind }) => kind),
    ),
    byAction: outcomesByAction(own),
    dbWalBytes: span(
      samples,
      (sample) => Number(sample.dbBytes) + Number(sample.walBytes),
    ),
    fds: span(samples, (sample) => sample.fds),
    name: node.name,
    pids: [...new Set(samples.map(({ pid }) => pid))],
    rssBytes: span(samples, (sample) => sample.rssBytes),
    sampler: actionStats(records.filter(({ action }) => action === "sample")),
    threads: span(samples, (sample) => sample.threads),
    turnEnds: soak.actors.find((actor) => actor.node === node)?.turnEnds ?? {},
  };
};

/** @param {SoakInput} input @param {string} run */
const runDirectory = ({ options, root }, run) => {
  if (options.out === undefined) {
    const directory = join(root, ".artifacts", "lab", "soak", run);
    makeDirectory(root, directory);
    return directory;
  }
  const directory = resolve(options.out);
  if (existsSync(directory) && readdirSync(directory).length > 0) {
    throw new Error(
      `--out ${directory} is not empty; give each run its own folder.`,
    );
  }
  mkdirSync(directory, { mode: 0o700, recursive: true });
  return directory;
};

/** The run's state, before the soak touches any Node. @param {SoakInput} input @param {Readonly<{ halt: AbortSignal; startedAt: Date }>} start @returns {Soak} */
const newSoak = (input, { halt, startedAt }) => {
  const run = runIdOf(startedAt.toISOString());
  return {
    actors: [],
    alerts: [],
    clock: { endsAt: Number.POSITIVE_INFINITY, loadStartedAt: 0 },
    directory: runDirectory(input, run),
    faultActive: new Set(),
    faultsHalted: { value: false },
    formerRoots: new Set(),
    gaps: [],
    halt,
    input,
    plannedPids: new Set(),
    records: [],
    run,
    samples: [],
    seenBelow: new Set(),
    startedAt: startedAt.getTime(),
    suspects: new Set(),
    unresolved: [],
  };
};

/** The plan of the run, written before any load: no path, no repository name. @param {Soak} soak */
const manifestOf = (soak) => {
  const { lab, options } = soak.input;
  return {
    actions: actionWeights,
    blocked: [
      "Cross-Node child Sessions need the lab's SSH fleet, which runs on Linux only (up --ssh).",
    ],
    cleanup:
      "The run archives every Session it created and disables its routines; pnpm dev:lab down --purge removes the lab.",
    nodes: lab.nodes.map(({ name, profile }) => ({ name, profile })),
    options: { ...options, out: undefined, projects: options.projects.length },
    run: soak.run,
    scenario: "soak",
    schemaVersion: 2,
    startedAt: new Date(soak.startedAt).toISOString(),
  };
};

/** The load limit each Node read at its start, as its config.toml holds it, and the Nodes restarted to read it. @param {Soak} soak @param {ReadonlyArray<string>} restarted */
const setupOf = (soak, restarted) => ({
  maxLoadPerCpu: Object.fromEntries(
    soak.actors.map(({ node }) => [
      node.name,
      readNodeSetting(node.maiaHome, "max_load_per_cpu") ?? "unset",
    ]),
  ),
  maxLoadPerCpuRestarted: restarted,
});

/** Readies the actors, raises the load limit, and takes each Node's baseline. @param {Soak} soak @param {string} gatewayUrl */
const setUp = async (soak, gatewayUrl) => {
  soak.input.lab.nodes.forEach((node, index) => {
    soak.actors.push(newActor(soak.input, { gatewayUrl, index, node }));
  });
  const restarted = await applyLoadLimit(soak);
  const { rows } = await readHost();
  await inTurn(soak.actors, async (actor) => {
    actor.baseline = await baselineOf(soak, actor, rows);
    actor.pid = await pinNode(soak, actor);
  });
  writeManifest(soak.directory, {
    ...manifestOf(soak),
    projects: soak.actors.map(({ node, projects }) => ({
      node: node.name,
      projects: projects.map(({ id, repository }) => ({
        github: repository !== undefined,
        id,
      })),
    })),
    sessionCaps: Object.fromEntries(
      soak.actors.map(({ cap, node }) => [node.name, cap]),
    ),
    setup: setupOf(soak, restarted),
  });
};

/** Starts a Node that went down after the last sample again, as a crash, then cleans up after the run on it; a failure goes on the unresolved list and the next Node goes on. @param {Soak} soak @param {Actor} actor */
const bringBackAndClean = async (soak, actor) => {
  const node = actor.node.name;
  try {
    const { runtime } = labDirectories(actor.node, soak.input.lab);
    if (nodeState(runtime).state !== "running") {
      const previousPid = actor.pid;
      const late = { afterLastSample: true, previousPid };
      raise(soak, { kind: "node-exit", node, severity: "error", ...late });
      await recoverCrash(soak, actor);
    }
    await cleanUpNode(soak, actor);
  } catch (error) {
    const message = withoutHome(messageOf(error));
    soak.unresolved.push(`Lab Node ${node}: cleanup failed: ${message}`);
  }
};

/** Runs the actors, the sampler and the faults until the time ends or the run halts; then brings every Node back up and cleans up. @param {Soak} soak @param {AbortController} ending */
const load = async (soak, ending) => {
  soak.clock.loadStartedAt = Date.now();
  soak.clock.endsAt =
    soak.clock.loadStartedAt + soak.input.options.minutes * 60_000;
  const timer = globalThis.setTimeout(() => {
    ending.abort();
  }, soak.clock.endsAt - Date.now());
  try {
    const interval = soak.input.sampleMilliseconds ?? defaultSampleMilliseconds;
    await Promise.all([
      ...soak.actors.map((actor) => runActor(soak, actor)),
      runSampler(soak, interval),
      runFaults(soak),
    ]);
  } finally {
    globalThis.clearTimeout(timer);
    await inTurn(soak.actors, (actor) => bringBackAndClean(soak, actor));
  }
};

/** Whether the run found something to look at. @param {Soak} soak @param {ReadonlyArray<NodeSummary>} nodes @param {boolean} interrupted */
const failedRun = (soak, nodes, interrupted) =>
  interrupted ||
  soak.unresolved.length > 0 ||
  soak.alerts.some(({ severity }) => severity === "error") ||
  nodes.some(({ actions: stats }) => Object.keys(stats.failures).length > 0);

/** The run in numbers, per Node and in all. @param {Soak} soak @param {Readonly<{ finishedAt: Date; leftovers: Readonly<Record<string, Leftovers>> }>} end @returns {SoakSummary} */
const summaryOf = (soak, { finishedAt, leftovers }) => ({
  alerts: tally(soak.alerts.map(({ kind }) => kind)),
  blocked: manifestOf(soak).blocked,
  finishedAt: finishedAt.toISOString(),
  interrupted: soak.input.signal?.aborted === true,
  leftovers,
  minutes: (finishedAt.getTime() - soak.startedAt) / 60_000,
  nodes: soak.actors.map(({ node }) => nodeSummary(soak, node)),
  run: soak.run,
  seed: soak.input.options.seed,
  seqGaps: soak.gaps.length,
  unresolved: soak.unresolved,
});

/** Writes summary.json and completes the manifest with the commit. @param {Soak} soak @param {SoakSummary} summary */
const writeResults = (soak, summary) => {
  writeLeaf(
    join(soak.directory, "summary.json"),
    `${JSON.stringify(summary, undefined, 2)}\n`,
    false,
  );
  const head = runRepositoryGit({
    arguments: words("rev-parse HEAD"),
    cwd: soak.input.root,
  });
  const finished = {
    commit: head.stdout.trim(),
    finishedAt: summary.finishedAt,
  };
  writeManifest(soak.directory, { ...manifestOf(soak), ...finished });
};

/**
 * Runs the soak on the running lab Nodes and writes, to `--out` or
 * `.artifacts/lab/soak/<run>/`: manifest.json, actions.ndjson, health.ndjson,
 * alerts.ndjson, faults.ndjson and summary.json. When the time ends or the
 * signal aborts, nothing new starts; the run joins every loop, brings every
 * Node back up, archives every Session it created, disables its routines,
 * waits for leftovers to settle, and then closes the gateway.
 * @param {SoakInput} input @returns {Promise<SoakResult>}
 */
export const runSoak = async (input) => {
  const now = input.now ?? (() => new Date());
  const ending = new globalThis.AbortController();
  const signals = [ending.signal, input.signal].filter(
    (signal) => signal !== undefined,
  );
  const halt = globalThis.AbortSignal.any(signals);
  const soak = newSoak(input, { halt, startedAt: now() });
  writeManifest(soak.directory, manifestOf(soak));
  const { value: leftovers } = await withGateway(
    input.gatewayPort,
    async (gatewayUrl) => {
      await setUp(soak, gatewayUrl);
      await load(soak, ending);
      const settled = await settleLeftovers(soak);
      await sampleAll(soak, soak.clock.endsAt).catch(() => "skipped");
      return settled;
    },
  );
  const summary = summaryOf(soak, { finishedAt: now(), leftovers });
  writeResults(soak, summary);
  const failed = failedRun(soak, summary.nodes, summary.interrupted);
  return { directory: soak.directory, failed, summary };
};

/** @param {number | undefined} bytes */
const mebibytes = (bytes) =>
  bytes === undefined ? "-" : (bytes / mebibyte).toFixed(0);

/** @param {number | undefined} count */
const plain = (count) => (count === undefined ? "-" : String(count));

/** @param {Readonly<{ first: number; last: number; peak: number }> | undefined} value @param {(value: number | undefined) => string} format */
const triple = (value, format) =>
  value === undefined
    ? "-"
    : [value.first, value.last, value.peak]
        .map((part) => format(part))
        .join("/");

/** @param {Readonly<Record<string, number>>} counts */
const total = (counts) =>
  Object.values(counts).reduce((sum, count) => sum + count, 0);

/** @param {NodeSummary} node */
const tableRow = (node) => [
  node.name,
  String(node.actions.count),
  String(node.actions.ok),
  String(total(node.actions.refusals)),
  String(total(node.actions.failures)),
  String(node.actions.faults),
  plain(node.actions.p50),
  plain(node.actions.p95),
  triple(node.rssBytes, mebibytes),
  triple(node.fds, plain),
  triple(node.threads, plain),
  triple(node.dbWalBytes, mebibytes),
  JSON.stringify(node.alerts),
];

/** The failure and refusal codes and the turn ends of a Node, a line each when it has any. @param {NodeSummary} node */
const codeLines = ({ actions: stats, name, turnEnds }) =>
  /** @type {ReadonlyArray<readonly [string, Counts]>} */ ([
    ["failures", stats.failures],
    ["refusals", stats.refusals],
    ["turn ends", turnEnds],
  ]).flatMap(([label, counts]) =>
    total(counts) === 0
      ? []
      : [`Node ${name} ${label}: ${JSON.stringify(counts)}`],
  );

/** Lines of cells, each column as wide as its widest cell. @param {ReadonlyArray<ReadonlyArray<string>>} rows */
const columns = (rows) => {
  const widths = (rows[0] ?? []).map((_, index) =>
    Math.max(...rows.map((row) => (row[index] ?? "").length)),
  );
  return rows.map((row) =>
    row
      .map((cell, index) => cell.padEnd(widths[index] ?? 0))
      .join("  ")
      .trimEnd(),
  );
};

/** The run as a compact table: per Node, its actions, latency, memory, descriptors, threads, database and alerts; then the alerts, codes and what stays uncovered. @param {SoakResult} result */
export const describeSoak = ({ directory, summary }) => {
  const header = words(
    "node actions ok refused failed fault p50ms p95ms rssMiB fds threads db+walMiB alerts",
  );
  return [
    `Soak ${summary.run}: ${summary.minutes.toFixed(1)} min, seed ${String(summary.seed)}${summary.interrupted ? ", interrupted" : ""}. Memory, descriptors, threads and database read first/last/peak. Evidence: ${directory}`,
    ...columns([header, ...summary.nodes.map((node) => tableRow(node))]),
    `Alerts: ${JSON.stringify(summary.alerts)}; event gaps: ${String(summary.seqGaps)}; leftovers: ${JSON.stringify(summary.leftovers)}`,
    ...summary.nodes.flatMap((node) => codeLines(node)),
    ...summary.unresolved,
    `Not covered: ${summary.blocked.join(" ")}`,
  ].join("\n");
};
