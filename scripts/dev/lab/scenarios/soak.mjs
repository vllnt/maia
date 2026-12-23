import { execFile, spawn } from "node:child_process";
import console from "node:console";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import process from "node:process";
import { setTimeout as delay } from "node:timers/promises";

import { runRepositoryGit } from "../../../lib/process.mjs";
import * as isolation from "../../isolation.mjs";
import { nodeBuildCommand } from "../../run/node.mjs";
import { writeNodeSetting } from "../../run/node-config.mjs";
import { failure } from "../nodes/connect.mjs";
import { pick, text } from "../nodes/json.mjs";
import * as record from "../nodes/record.mjs";

import { writeManifest } from "./smoke.mjs";
import * as rules from "./soak-rules.mjs";
import * as stress from "./stress.mjs";

/**
 * `pnpm dev:lab scenario soak`: one actor per running lab Node takes seeded,
 * weighted everyday actions on Codex Sessions against the offline gateway, a
 * sampler reads each Node's health every minute and raises alerts, and a
 * schedule restarts, kills or updates Nodes. An actor's steps, its Node's
 * samples and its faults take turns under one lock. The run archives every
 * Session it created before it closes the gateway (D-133).
 */

/** @typedef {import("../nodes/record.mjs").LabNode} LabNode */
/** @typedef {import("./stress.mjs").ProcessRow} ProcessRow */
/** @typedef {Readonly<{ start: (node: LabNode) => Promise<unknown>; stop: (node: LabNode) => Promise<unknown> }>} NodeHost Starts a lab Node, or stops one through the SDK; lab.mjs supplies both. */
/** @typedef {Readonly<{ cli: import("../nodes/cli.mjs").CliAsync; cliSync: import("../nodes/cli.mjs").Cli; gatewayPort: number; host: NodeHost; lab: import("../nodes/record.mjs").Lab; options: rules.SoakOptions; root: string; signal?: AbortSignal }>} SoakInput */
/** @typedef {"archived" | "live" | "stopped"} State */
/** @typedef {{ archivedAt?: number | undefined; coding: boolean; completed: Array<string>; cursor: number; excusedAt: number; id: string; projectId: string; state: State; turnAt: number }} Tracked `excusedAt`: when the soak last stopped, interrupted or archived it; `turnAt`: when the soak first saw its newest turn, or it. */
/** @typedef {{ from: number; sessionId: string; since: number; state: string }} Turn `from`: the earliest the turn can have started; `since`: when the soak first saw it. */
/** @typedef {Readonly<{ id: string; path: string }>} Project */
/** @typedef {Readonly<{ action: string; code?: string | undefined; exit: number; message?: string | undefined; ms: number; node: string; op: string; outcome: rules.Outcome; sessionId?: string | undefined; t: string; turnId?: string | undefined }>} ActionRecord */
/** @typedef {Readonly<{ descendants: ReadonlySet<string>; tempEntries: number; worktrees: number }>} Holdings */
/** @typedef {Readonly<{ processes: ReadonlyArray<string>; tempEntries: number; worktrees: number }>} Leftover */
/** @typedef {Readonly<{ count: number; failures: Record<string, number>; faults: number; ok: number; p50?: number; p95?: number; refusals: Record<string, number> }>} Stats */
/** @typedef {Readonly<{ actions: Stats; alerts: Record<string, number>; name: string; readings: Readonly<Record<string, ReadonlyArray<number>>>; turnEnds: Record<string, number> }>} NodeSummary */
/** @typedef {Readonly<{ directory: string; failed: boolean; summary: Readonly<{ alerts: Record<string, number>; interrupted: boolean; leftovers?: unknown; nodes: ReadonlyArray<NodeSummary>; run: string; unresolved: ReadonlyArray<string> }> }>} SoakResult */
/** @typedef {{ baseline: Holdings; cap: number; connectionId: string; ended: Set<string>; heldAt: number; history: Array<Readonly<Record<string, unknown>>>; inFlight: number; lock: Promise<unknown>; node: LabNode; ordinal: number; pending?: (() => Promise<void>) | undefined; pid?: number | undefined; projects: ReadonlyArray<Project>; random: () => number; recovery?: ((at: number) => void) | undefined; routineId?: string | undefined; sessions: Map<string, Tracked>; started?: string | undefined; turnEnds: Record<string, number>; turns: Map<string, Turn> }} Actor `heldAt`: when a fault last held the Node. */
/** @typedef {{ actors: Array<Actor>; alerts: Array<Readonly<Record<string, unknown>>>; directory: string; faultActive: Set<string>; faultsHalted: boolean; formerRoots: Set<number>; halt: AbortSignal; input: SoakInput; noticed: Set<string>; plannedPids: Set<number>; records: Array<ActionRecord>; run: string; seenBelow: Set<string>; startedAt: number; suspects: Set<string>; unresolved: Array<string> }} Soak */
/** @typedef {Readonly<{ code?: string | undefined; ok: boolean; value: unknown }>} Answer */
/** @typedef {(line: string | ReadonlyArray<string>, input?: string) => Promise<Answer>} Run Runs one logged CLI call; a line splits on spaces. */
/** @typedef {Readonly<{ actor: Actor; run: Run; soak: Soak }>} Context An actor and its call runner under one action name. */
/** @typedef {(context: Context, target: Tracked) => Promise<unknown>} Act */

const model = "soak-model";
const home = homedir();
const ownActions = new Set(["cleanup", "fault", "sample"]);
const turnStarts = new Set(["create", "fault", "fork", "sendNow", "sendQueue"]);

/** Pauses, or less when the signal aborts; never throws. @param {number} milliseconds @param {AbortSignal} signal */
const rest = (milliseconds, signal) =>
  delay(Math.max(0, milliseconds), undefined, { signal }).catch(() => "");

/** Runs the work for each item, one after the other. @template T, R @param {ReadonlyArray<T>} items @param {(item: T) => Promise<R>} work */
const inTurn = (items, work) =>
  items.reduce(
    (done, item) => done.then(async (all) => [...all, await work(item)]),
    Promise.resolve(/** @type {ReadonlyArray<R>} */ ([])),
  );

/** Runs the work after the actor's earlier locked work. @template T @param {Actor} actor @param {() => Promise<T>} work */
const locked = (actor, work) => {
  const next = actor.lock.then(work, work);
  actor.lock = next.catch(() => "settled");
  return next;
};

/** @template T @param {() => number} random @param {ReadonlyArray<T>} items @returns {T | undefined} */
const pickOne = (random, items) => items[Math.floor(random() * items.length)];

/** @param {unknown} value @param {ReadonlyArray<string>} keys @returns {ReadonlyArray<unknown>} */
const listAt = (value, ...keys) => {
  const found = pick(value, ...keys);
  return Array.isArray(found) ? found : [];
};

/** A command's output, read without blocking the gateway this process serves; a failure gives undefined. @param {string} line @returns {Promise<string | undefined>} */
const output = (line) =>
  new Promise((done) => {
    const [command = "", ...arguments_] = line.split(" ");
    const options = { encoding: /** @type {const} */ ("utf8"), maxBuffer: 1e8 };
    execFile(command, arguments_, options, (error, stdout) => {
      done(error === null ? stdout : undefined);
    });
  });

const processTable = async () => {
  const table = await output("ps -axo pid=,ppid=,rss=,time=,lstart=");
  return stress.parseProcesses(table ?? "");
};

/** A process's start time and command line. @param {number} pid */
const processOf = async (pid) => {
  const line = await output(`ps -p ${String(pid)} -o lstart=,command=`);
  const parts = line?.trim().split(/\s+/u) ?? [];
  const started = parts.slice(0, 5).join(" ");
  return { command: parts.slice(5).join(" "), started };
};

/** @param {string} path */
const entriesOf = (path) =>
  fs.existsSync(path) ? fs.readdirSync(path).length : 0;

/** @param {string} path */
const sizeOf = (path) => fs.statSync(path, { throwIfNoEntry: false })?.size;

/** @param {Soak} soak @param {LabNode} node */
const directoriesOf = (soak, node) =>
  record.labDirectories(node, soak.input.lab);

/** The Node's pid from its descriptor, when it runs. @param {Soak} soak @param {LabNode} node */
const runningPid = (soak, node) => {
  const state = isolation.nodeState(directoriesOf(soak, node).runtime);
  return state.state === "running" ? state.pid : undefined;
};

/** Appends a line to one of the run's files, stamped with the time. @template {Readonly<Record<string, unknown>>} T @param {Soak} soak @param {string} file @param {T} value */
const append = (soak, file, value) => {
  const line = { t: new Date().toISOString(), ...value };
  const path = join(soak.directory, file);
  record.writeLeaf(path, `${JSON.stringify(line)}\n`, true);
  return line;
};

/** Records an alert in alerts.ndjson and on stderr; with a key, once. @param {Soak} soak @param {Readonly<Record<string, unknown> & { kind: string; node: string; severity: string }>} alert @param {string} [key] */
const raise = (soak, alert, key) => {
  if (key !== undefined && soak.noticed.has(key)) return;
  if (key !== undefined) soak.noticed.add(key);
  const message = text(alert.message)?.replaceAll(home, "$HOME");
  soak.alerts.push(append(soak, "alerts.ndjson", { ...alert, message }));
  const { kind, node, severity, ...detail } = alert;
  const shown = JSON.stringify({ ...detail, message });
  console.error(`soak alert [${severity}] Node ${node} ${kind}: ${shown}`);
};

/** Raises an error the harness met; the run goes on. @param {Soak} soak @param {string} context @returns {(error: unknown) => void} */
const harnessError = (soak, context) => (error) => {
  const message = `${context}: ${stress.messageOf(error)}`;
  raise(soak, { kind: "harness", message, node: "*", severity: "error" });
};

/** A call's record: its operation (its first words), the Session and turn it names or made, and its error message without the home folder. @param {ReadonlyArray<string>} words @param {Readonly<{ error: unknown; ok: boolean; value: unknown }>} answer */
const callFields = (words, { error, ok, value }) => {
  const id = (/** @type {string} */ key) =>
    text(pick(value, key) ?? pick(value, "items", "0", key));
  const named = words.find((word) => word.startsWith("session_"));
  const message = ok ? undefined : text(pick(error, "message"));
  const op = words.filter((word) => /^[a-z]+$/u.test(word)).slice(0, 4);
  return {
    message: message && rules.redactMessage(message, home),
    op: op.join(" "),
    sessionId: id("sessionId") ?? named,
    turnId: id("turnId"),
  };
};

/**
 * Times one CLI call of an actor, logs it to actions.ndjson as ok, refusal,
 * failure or fault, and answers the call's inner result, or the outer one
 * `node status` gives. A success of the actor's own ends a fault's recovery,
 * and one that starts a turn books it.
 * @param {Soak} soak @param {Actor} actor @param {Readonly<{ action: string; input?: string | undefined; line: string | ReadonlyArray<string> }>} call @returns {Promise<Answer>}
 */
const call = async (soak, actor, { action, input, line }) => {
  const words = typeof line === "string" ? line.split(" ") : line;
  const [begun, node] = [performance.now(), actor.node.name];
  const result = await soak.input.cli(actor.node, words, {
    input,
    timeout: 6e4,
  });
  const answer = pick(result.value, "result");
  const value = pick(answer, "result") ?? answer;
  const error = pick(result.value, "error");
  const code = text(pick(error, "code"));
  const planned = soak.faultActive.has(node);
  const outcome = rules.classify({ code, exit: result.status, planned });
  const ok = outcome === "ok";
  const fields = callFields(words, { error, ok, value });
  const ms = Math.round(performance.now() - begun);
  const entry = { action, code, exit: result.status, ms, node, outcome };
  soak.records.push(append(soak, "actions.ndjson", { ...entry, ...fields }));
  const { sessionId, turnId } = fields;
  if (ok && !ownActions.has(action)) actor.recovery?.(performance.now());
  const starts = ok && turnStarts.has(action) && turnId !== undefined;
  if (starts && sessionId !== undefined) {
    noteTurn(soak, actor, { sessionId, turnId });
  }
  return { code, ok, value };
};

/** @param {Soak} soak @param {Actor} actor @param {string} action @returns {Context} */
const contextOf = (soak, actor, action) => ({
  actor,
  run: (line, input) => call(soak, actor, { action, input, line }),
  soak,
});

/** @param {Actor} actor @param {ReadonlyArray<State>} states */
const sessionsIn = (actor, states) =>
  [...actor.sessions.values()].filter(({ state }) => states.includes(state));

/** @param {string} id @param {string} projectId @param {number} turnAt @returns {Tracked} */
const tracked = (id, projectId, turnAt) => {
  const fresh = { coding: false, completed: [], cursor: 0, excusedAt: 0 };
  return { ...fresh, id, projectId, state: "live", turnAt };
};

/** The tracked Session, tracked from now when new. @param {Actor} actor @param {Readonly<{ at?: number; coding?: boolean; id: string; projectId: string }>} session */
const track = (actor, { at = Date.now(), coding = false, id, projectId }) => {
  const session = actor.sessions.get(id) ?? tracked(id, projectId, at);
  session.coding ||= coding;
  actor.sessions.set(id, session);
  return session;
};

/** Writes a turn's end to turns.ndjson; a failed or lost turn nothing explains raises an alert. @param {Soak} soak @param {Actor} actor @param {Turn & Readonly<{ turnId: string }>} turn */
const endTurn = (soak, actor, turn) => {
  const { from, sessionId, since, state, turnId } = turn;
  const session = actor.sessions.get(sessionId);
  actor.turns.delete(turnId);
  actor.ended.add(turnId);
  actor.turnEnds[state] = (actor.turnEnds[state] ?? 0) + 1;
  if (state === "completed") session?.completed.push(turnId);
  const explainedAt = Math.max(actor.heldAt, session?.excusedAt ?? 0);
  const [excused, ms] = [explainedAt >= from, Date.now() - since];
  const line = { excused, ms, node: actor.node.name, sessionId, state, turnId };
  append(soak, "turns.ndjson", line);
  if (rules.turnEnding({ explainedAt, from, state }) !== "alert") return;
  raise(soak, { kind: `turn-${state}`, severity: "error", ...line });
};

/** Books what the soak learned of a turn: an open turn stays watched, an ended one goes to turns.ndjson once. A turn first seen ended can have started any time after the Session's newest turn before it. @param {Soak} soak @param {Actor} actor @param {Readonly<{ sessionId: string; state?: string | undefined; turnId: string }>} seen */
const noteTurn = (soak, actor, { sessionId, state = "queued", turnId }) => {
  if (actor.ended.has(turnId)) return;
  const [session, known, now] = [
    actor.sessions.get(sessionId),
    actor.turns.get(turnId),
    Date.now(),
  ];
  const open = rules.isOpenTurn(state);
  const earliest = open ? now : (session?.turnAt ?? now);
  if (known === undefined && session !== undefined) session.turnAt = now;
  const turn = { from: known?.from ?? earliest, sessionId, state };
  const since = known?.since ?? now;
  if (open) actor.turns.set(turnId, { ...turn, since });
  else endTurn(soak, actor, { ...turn, since, turnId });
};

/** Reads a Project's Sessions, page by page, and books each one this run created: its state, archive time and latest turn. Answers false when the Node did not answer a page. @param {Context} context @param {string} projectId @param {string} [after] @returns {Promise<boolean>} */
const listSessions = async (context, projectId, after) => {
  const { actor, run, soak } = context;
  const page = after === undefined ? "" : ` --after ${after}`;
  const line = `session list --project ${projectId} --limit 100${page}`;
  const listed = await run(line);
  if (!listed.ok) return false;
  listAt(listed.value, "items").forEach((item) => {
    const id = text(pick(item, "id"));
    const at = Date.parse(String(pick(item, "createdAt")));
    if (id === undefined || !(at >= soak.startedAt)) return;
    const session = track(actor, { at, id, projectId });
    const archived = Date.parse(String(pick(item, "archivedAt")));
    if (!Number.isNaN(archived)) session.archivedAt ??= archived;
    const stopped = pick(item, "state") === "stopped" ? "stopped" : "live";
    session.state = session.archivedAt === undefined ? stopped : "archived";
    const turnId = text(pick(item, "latestTurnId"));
    const state = text(pick(item, "latestTurnState"));
    if (turnId === undefined) return;
    noteTurn(soak, actor, { sessionId: id, state, turnId });
  });
  const next = text(pick(listed.value, "nextCursor"));
  return next === undefined || listSessions(context, projectId, next);
};

/** Runs a mutation of a Session at the revision read right before it; answers whether it went through. @param {Run} run @param {string} sessionId @param {string} line It ends with its revision flag. */
const revised = async (run, sessionId, line) => {
  const shown = await run(`session show ${sessionId}`);
  const revision = text(pick(shown.value, "session", "revision"));
  if (revision === undefined) return false;
  const changed = await run(`${line} ${revision}`);
  return changed.ok;
};

const states = { archive: "archived", resume: "live", stop: "stopped" };

/** Stops, resumes or archives a Session at its revision; a resume first retires a Session at the cap. @param {"archive" | "resume" | "stop"} verb @returns {Act} */
const transition = (verb) => async (context, session) => {
  const { actor, run, soak } = context;
  if (verb === "resume") await retire(soak, actor);
  else session.excusedAt = Date.now();
  const line = `session ${verb} ${session.id} --expected-revision`;
  if (!(await revised(run, session.id, line))) return false;
  session.state = /** @type {State} */ (states[verb]);
  if (verb === "archive") session.archivedAt ??= Date.now();
  return true;
};

/** Stops and archives a Session; answers what it missed. @param {Context} context @param {Tracked} session */
const stopAndArchive = async (context, session) => {
  const { actor, soak } = context;
  session.excusedAt = Date.now();
  const lane = { cli: soak.input.cli, node: actor.node };
  if (!(await stress.stopSession(lane, session.id))) return "stopped";
  session.state = "stopped";
  const archived = await transition("archive")(context, session);
  return archived ? undefined : "archived";
};

/** Stops and archives the oldest live Session while the Node sits at its Session cap. @param {Soak} soak @param {Actor} actor */
const retire = async (soak, actor) => {
  const live = sessionsIn(actor, ["live"]);
  if (live[0] === undefined || live.length < actor.cap) return;
  await stopAndArchive(contextOf(soak, actor, "retire"), live[0]);
};

/** A prompt the gateway holds for one of the given times. @param {Context} context @param {ReadonlyArray<number>} holds */
const prompt = ({ actor, soak }, holds) => {
  actor.ordinal += 1;
  const hold = String(pickOne(actor.random, holds) ?? 0);
  const label = `soak ${soak.run} node ${actor.node.name} #${String(actor.ordinal)}`;
  return `Reply with one short sentence. ${label} maia-soak-delay=${hold}`;
};

/** Creates or forks a Session and books it; a coding one counts in flight until the Node answers, since the Node makes its worktree first. @param {Context} context @param {Readonly<{ coding: boolean; projectId: string; words: ReadonlyArray<string> }>} made */
const making = async ({ actor, run, soak }, { coding, projectId, words }) => {
  await retire(soak, actor);
  const flight = coding ? 1 : 0;
  actor.inFlight += flight;
  const made = await run(words).finally(() => {
    actor.inFlight -= flight;
  });
  const id = text(pick(made.value, "sessionId"));
  if (id !== undefined) track(actor, { coding, id, projectId });
};

/** Creates a Codex Session with a first turn, half of them coding Sessions on `HEAD`. @type {Act} */
const create = async (context, { projectId }) => {
  const { actor, soak } = context;
  await listSessions(context, projectId);
  const coding = actor.random() < 0.5;
  const line = `session create --project ${projectId} --connection ${stress.connectionName} --harness codex-cli --model ${model}${coding ? " --base HEAD" : ""}`;
  const first = prompt(context, [2000, 8000, 20_000]);
  const command = `${soak.run}-${actor.node.name}-${String(actor.ordinal)}`;
  const words = [...line.split(" "), "--text", first, "--command-id", command];
  await making(context, { coding, projectId, words });
};

/** Forks a Session at a turn it may fork at: a coding Session's newest turn once it completed, any completed turn of another. @type {Act} */
const fork = async (context, session) => {
  const { coding, completed, id, projectId } = session;
  const shown = await context.run(`session show ${id}`);
  const latest = pick(shown.value, "session");
  const latestState = text(pick(latest, "latestTurnState"));
  const latestTurnId = text(pick(latest, "latestTurnId"));
  const found = { coding, completed, latestState, latestTurnId };
  const turnId = pickOne(context.actor.random, rules.forkTurns(found));
  if (turnId === undefined) return;
  const words = ["session", "fork", id, "--turn", turnId, "--yes"];
  await making(context, { coding, projectId, words });
};

/** Interrupts the running turn of a live Session, or edits, promotes or cancels a queued one. @param {"interrupt" | "queue"} verb @returns {Act} */
const queued = (verb) => async (context, session) => {
  const { actor, run } = context;
  const listed = await run(`session turn queue list --session ${session.id}`);
  const active = text(pick(listed.value, "activeTurn", "id"));
  if (verb === "interrupt") {
    if (active === undefined) return;
    session.excusedAt = Date.now();
    const line = `session turn interrupt ${active} --expected-session-revision`;
    return revised(run, session.id, line);
  }
  const item = pickOne(actor.random, listAt(listed.value, "queue"));
  const turnId = text(pick(item, "id"));
  const revision = text(pick(item, "revision"));
  if (turnId === undefined || revision === undefined) return;
  const verbs = ["edit", "edit", "promote", "cancel"];
  const change = pickOne(actor.random, verbs) ?? "edit";
  const line = `session turn queue ${change} ${turnId} --expected-turn-revision ${revision}`;
  if (change !== "edit") return run(line);
  return run(`${line} --prompt-stdin`, prompt(context, [0, 2000]));
};

/** Creates the actor's routine once, active with its first slot a day after the run so the soak alone fires it; then runs it and books the Sessions its fires start. @type {Act} */
const routine = async (context, { projectId }) => {
  const { actor, run, soak } = context;
  const { connectionId, node, routineId } = actor;
  if (routineId === undefined) {
    const minutes = soak.input.options.minutes + 1440;
    const startsAt = new Date(Date.now() + minutes * 60_000).toISOString();
    const schedule = { everyMinutes: 1440, startsAt };
    const fields = { connectionId, executor: "codex-cli", model, projectId };
    const template = { ...fields, prompt: prompt(context, [0]) };
    const commandId = `${soak.run}-${node.name}-routine`;
    const input = { commandId, name: `Soak ${node.name}`, schedule, template };
    const line = "routine create --input-stdin --yes";
    const created = await run(line, JSON.stringify(input));
    actor.routineId = text(pick(created.value, "routine", "id"));
    return;
  }
  await retire(soak, actor);
  await run(`routine run ${routineId} --yes`);
  const runs = await run(`routine runs ${routineId}`);
  listAt(runs.value, "items").forEach((fire) => {
    const id = text(pick(fire, "sessionId"));
    if (id !== undefined) track(actor, { id, projectId });
  });
};

/** Reads a page of a Session's events after the last one seen and raises a gap in the cursors. @type {Act} */
const events = async ({ actor, run, soak }, session) => {
  const { cursor: after, id } = session;
  const line = `session events list --session ${id} --after ${String(after)} --limit 32`;
  const listed = await run(line);
  const items = listAt(listed.value, "items");
  const cursors = items.map((item) => Number(pick(item, "sessionCursor")));
  session.cursor = cursors.at(-1) ?? after;
  const missing = rules.seqGaps(after, cursors);
  if (missing.length === 0) return;
  const alert = { after, kind: "lost-events", missing, sessionId: id };
  raise(soak, { ...alert, node: actor.node.name, severity: "error" });
};

/** An action of plain calls in order, each a line and its standard input. @param {(context: Context, target: Tracked) => ReadonlyArray<readonly [string | ReadonlyArray<string>, string?]>} plan @returns {Act} */
const calls = (plan) => (context, target) =>
  inTurn(plan(context, target), ([line, input]) => context.run(line, input));

/** Sends a turn queued or as a steer. @param {"now" | "queue"} mode @param {ReadonlyArray<number>} holds */
const send = (mode, holds) =>
  calls((context, { id }) => {
    const line = `session turn send --session ${id} --prompt-stdin --${mode}`;
    return [[line, prompt(context, holds)]];
  });

const goal = calls(({ soak }, { id }) => {
  const set = `goal set ${id} --budget-turns 5 --dod`.split(" ");
  const dod = "The reply names the soak run.";
  const intent = `Soak goal for run ${soak.run}.`;
  return [[[...set, dod], intent], [`goal show ${id}`], [`goal clear ${id}`]];
});

const live = /** @type {const} */ (["live"]);
const open = /** @type {const} */ (["live", "stopped"]);

/** @type {Act} */
const list = (context, { projectId }) => listSessions(context, projectId);

/** Each action: its weight, the Session states it needs ("project" acts on a Project), and what it does. @type {Readonly<Record<string, readonly [number, ReadonlyArray<State> | "project", Act]>>} */
const actions = {
  archive: [1, open, transition("archive")],
  create: [6, "project", create],
  events: [3, ["live", "stopped", "archived"], events],
  fork: [1, open, fork],
  goal: [2, open, goal],
  interrupt: [2, live, queued("interrupt")],
  list: [3, "project", list],
  panel: [0.3, "project", calls(() => [["panel open --yes"]])],
  queue: [3, live, queued("queue")],
  resume: [2, ["stopped"], transition("resume")],
  routine: [1, "project", routine],
  sendNow: [3, live, send("now", [2000, 8000, 20_000])],
  sendQueue: [5, live, send("queue", [0, 2000, 8000])],
  stop: [2, live, transition("stop")],
};

/** What an action can act on now: Sessions in the states it needs, or a stand-in per Project. @param {Actor} actor @param {ReadonlyArray<State> | "project"} needs @returns {ReadonlyArray<Tracked>} */
const candidates = (actor, needs) =>
  needs === "project"
    ? actor.projects.map(({ id }) => tracked(id, id, 0))
    : sessionsIn(actor, needs);

/** One step: a weighted action among those with something to act on; a harness error raises an alert and the run goes on. @param {Soak} soak @param {Actor} actor */
const step = async (soak, actor) => {
  const weights = Object.entries(actions).flatMap(([name, [weight, needs]]) =>
    candidates(actor, needs).length > 0
      ? [/** @type {const} */ ([name, weight])]
      : [],
  );
  const name = rules.weightedChoice(actor.random, weights) ?? "";
  const [, needs, act] = actions[name] ?? [0, [], () => Promise.resolve()];
  const target = pickOne(actor.random, candidates(actor, needs));
  if (target === undefined) return;
  const failed = harnessError(soak, `${actor.node.name} ${name}`);
  await act(contextOf(soak, actor, name), target).catch(failed);
};

/** An actor's loop: one step under its lock per pace, jittered by a fifth. @param {Soak} soak @param {Actor} actor @returns {Promise<void>} */
const runActor = async (soak, actor) => {
  if (soak.halt.aborted) return;
  const begun = Date.now();
  await locked(actor, () => step(soak, actor));
  const pace = soak.input.options.pace * 1000 * (0.8 + 0.4 * actor.random());
  await rest(pace - (Date.now() - begun), soak.halt);
  return runActor(soak, actor);
};

/** Pins the Node's pid by its start time, so a kill never hits a reused pid. @param {Soak} soak @param {Actor} actor */
const pinNode = async (soak, actor) => {
  const pid = runningPid(soak, actor.node);
  const found = pid === undefined ? undefined : await processOf(pid);
  actor.started = found?.started;
  return pid;
};

/** Starts a Node and polls `node status` until ready; answers the new pid and the time it took. @param {Soak} soak @param {Actor} actor */
const startAndWait = async (soak, actor) => {
  const begun = performance.now();
  await soak.input.host.start(actor.node);
  const pid = await pinNode(soak, actor);
  if (pid !== undefined) soak.plannedPids.add(pid);
  const { run } = contextOf(soak, actor, "fault");
  const ready = await record.until(async () => {
    const status = await run("node status");
    return pick(status.value, "lifecycle") === "ready";
  }, 60_000);
  const took = Math.round(performance.now() - begun);
  return { newPid: pid, readyMilliseconds: ready ? took : undefined };
};

/** Stops a Node through the lab's own stop for a restart, or with SIGKILL once its pid still runs this Node, by command line and pinned start time. @param {Soak} soak @param {Actor} actor @param {"kill" | "restart"} kind */
const stopNode = async (soak, actor, kind) => {
  const pid = runningPid(soak, actor.node);
  if (pid === undefined) return { exitMilliseconds: 0 };
  const [begun, { name, profile }] = [performance.now(), actor.node];
  soak.formerRoots.add(pid);
  if (kind === "restart") await soak.input.host.stop(actor.node);
  else {
    const now = await processOf(pid);
    const same = rules.isLabNodeCommand(now.command, profile);
    if (!same || now.started !== actor.started) {
      throw new Error(
        `pid ${String(pid)} no longer runs Lab Node ${name}; nothing was killed.`,
      );
    }
    process.kill(pid, "SIGKILL");
    const gone = () => !isolation.processIsAlive(pid);
    if (!(await record.until(gone, 60_000))) {
      throw new Error(`Lab Node ${name} did not exit within 60 s of SIGKILL.`);
    }
  }
  const exitMilliseconds = Math.round(performance.now() - begun);
  return { exitMilliseconds, oldPid: pid };
};

/** Marks the actors' fault window while the work runs: a call that fails meanwhile is a fault, and the soak explains a turn open now that fails or loses its outcome. @template T @param {Soak} soak @param {ReadonlyArray<Actor>} actors @param {() => Promise<T>} work */
const hold = (soak, actors, work) => {
  const names = actors.map(({ node }) => node.name);
  actors.forEach((actor) => {
    actor.heldAt = Date.now();
    soak.faultActive.add(actor.node.name);
  });
  return work().finally(() => {
    names.forEach((name) => soak.faultActive.delete(name));
  });
};

/** Holds the actors under their locks: no step or sample of theirs runs meanwhile. @template T @param {Soak} soak @param {ReadonlyArray<Actor>} actors @param {() => Promise<T>} work @returns {Promise<T>} */
const holding = (soak, actors, work) =>
  actors.reduce(
    (inner, actor) => () => locked(actor, inner),
    () => hold(soak, actors, work),
  )();

/** Writes a recovery to faults.ndjson with the time to the actor's first own success, up to three minutes or the end of the run, and raises what it lacks. @param {Soak} soak @param {Actor} actor @param {Readonly<Record<string, unknown>> & Readonly<{ begun: number; readyMilliseconds?: number | undefined }>} fault */
const recovered = async (soak, actor, { begun, ...fault }) => {
  const success = new Promise((done) => {
    actor.recovery = done;
  });
  const window = Math.max(180_000, soak.input.options.pace * 1200 + 60_000);
  const waited = await Promise.race([success, rest(window, soak.halt)]);
  actor.recovery = undefined;
  const firstSuccessMilliseconds =
    typeof waited === "number" ? Math.round(waited - begun) : undefined;
  const line = { ...fault, firstSuccessMilliseconds, node: actor.node.name };
  append(soak, "faults.ndjson", line);
  const lacks = rules.recoveryAlerts({ ...line, runEnded: soak.halt.aborted });
  lacks.forEach((kind) => {
    raise(soak, { ...line, kind, severity: "error" });
  });
};

/** Restarts or kills one Node, a kill during a steer the gateway holds a minute, which the fault names; starts it again and measures how it recovers. @param {Soak} soak @param {Actor} actor @param {Readonly<Record<string, unknown>> & Readonly<{ kind: "kill" | "restart" }>} fault */
const restartNode = async (soak, actor, fault) => {
  const [session] = sessionsIn(actor, ["live"]);
  const { run } = contextOf(soak, actor, "fault");
  const line = `session turn send --session ${session?.id ?? ""} --prompt-stdin --now`;
  const kill = fault.kind === "kill" && session !== undefined;
  const held = kill
    ? await run(line, "Hold. maia-soak-delay=60000")
    : undefined;
  if (held !== undefined) await rest(3000, soak.halt);
  const begun = performance.now();
  const measured = await holding(soak, [actor], async () => ({
    ...(await stopNode(soak, actor, fault.kind)),
    ...(await startAndWait(soak, actor)),
  }));
  const heldTurnId = text(pick(held?.value, "turnId"));
  await recovered(soak, actor, { ...fault, begun, heldTurnId, ...measured });
};

/** Builds the Node with the lab's own build into build.log, without blocking the gateway. @param {Soak} soak @returns {Promise<number>} */
const build = (soak) =>
  new Promise((done) => {
    const { arguments_, command } = nodeBuildCommand(soak.input.root);
    const path = join(soak.directory, "build.log");
    const log = fs.openSync(path, record.leafFlags(true), 0o600);
    const child = spawn("nice", ["-n", "10", command, ...arguments_], {
      cwd: soak.input.root,
      stdio: ["ignore", log, log],
    });
    const end = (/** @type {number | null} */ code) => {
      fs.closeSync(log);
      done(code ?? 1);
    };
    child.once("error", () => {
      end(1);
    });
    child.once("exit", end);
  });

/** An update: builds the Node while every actor and sample waits, then restarts every Node; a failed build ends the fault schedule. @param {Soak} soak @param {number} minute */
const update = async (soak, minute) => {
  const exit = await holding(soak, soak.actors, () => build(soak));
  if (exit !== 0) {
    soak.faultsHalted = true;
    throw new Error(
      `the Node build exited ${String(exit)}; see build.log. No Node restarted and no later fault runs.`,
    );
  }
  const fault = { kind: /** @type {const} */ ("restart"), minute };
  await inTurn(soak.actors, (actor) =>
    restartNode(soak, actor, { ...fault, update: true }),
  );
};

/** Runs one scheduled fault, or writes why it skipped. @param {Soak} soak @param {rules.Fault} fault */
const runFault = async (soak, fault) => {
  const { kind, minute, node } = fault;
  const actor = soak.actors.find((each) => each.node.name === node);
  if (soak.faultsHalted || (kind !== "update" && actor === undefined)) {
    const why = soak.faultsHalted ? "an earlier update build failed" : "";
    const skipped = why || "no such Node";
    append(soak, "faults.ndjson", { ...fault, skipped });
    return;
  }
  const run =
    actor === undefined || kind === "update"
      ? update(soak, minute)
      : restartNode(soak, actor, { kind, minute });
  await run.catch(harnessError(soak, `fault ${kind}@${String(minute)}`));
};

/** Brings back a Node that went down outside any fault; its caller holds the actor's lock or the actors stopped. It puts the wait for the actor's first success in `actor.pending`, for the caller to await once it releases the lock the actor needs. @param {Soak} soak @param {Actor} actor */
const recoverCrash = async (soak, actor) => {
  const begun = performance.now();
  const started = await hold(soak, [actor], () => startAndWait(soak, actor));
  actor.pending = () =>
    recovered(soak, actor, { begun, kind: "crash-recovery", ...started });
};

/** Awaits the recovery a crash left, outside the actor's lock. @param {Actor} actor */
const awaitPending = async (actor) => {
  const pending = actor.pending;
  actor.pending = undefined;
  await pending?.();
};

/** Notes a change of a Node's process: planned by a fault, else a crash, which the soak recovers. @param {Soak} soak @param {Actor} actor */
const noteProcess = async (soak, actor) => {
  const [pid, previousPid] = [runningPid(soak, actor.node), actor.pid];
  const { plannedPids } = soak;
  const change = rules.classifyExit({ pid, plannedPids, previousPid });
  if (change === "same") return;
  const planned = change === "planned";
  const severity = planned ? "info" : "error";
  const exit = { kind: "node-exit", newPid: pid, planned, severity };
  const node = actor.node.name;
  if (previousPid !== undefined) raise(soak, { ...exit, node, previousPid });
  actor.history = [];
  actor.pid = pid;
  if (pid === undefined) await recoverCrash(soak, actor);
  else if (!planned) await pinNode(soak, actor);
};

/** Reads the state of up to 20 open turns; a turn still open once the soak archived its Session goes to turns.ndjson with the state it kept. @param {Context} context */
const settleTurns = ({ actor, run, soak }) =>
  inTurn([...actor.turns].slice(0, 20), async ([turnId, turn]) => {
    const { sessionId } = turn;
    const shown = await run(`session turn show ${turnId}`);
    const gone = shown.code === "resource_not_found";
    const state = gone ? "gone" : text(pick(shown.value, "turn", "state"));
    if (state === undefined) return;
    const archived = actor.sessions.get(sessionId)?.state === "archived";
    if (!archived || !rules.isOpenTurn(state)) {
      noteTurn(soak, actor, { sessionId, state, turnId });
    } else endTurn(soak, actor, { ...turn, state: `left-${state}`, turnId });
  });

/** The worktrees beyond what the run's coding Sessions may hold. @param {Actor} actor @param {number} count */
const excessOf = (actor, count) => {
  const sessions = [...actor.sessions.values()];
  const coding = sessions.filter((session) => session.coding);
  const { baseline, inFlight } = actor;
  const now = Date.now();
  const worktrees = { baseline: baseline.worktrees, coding, count, inFlight };
  return rules.excessWorktrees({ ...worktrees, now });
};

/** @param {Project} project */
const worktreeList = ({ path }) =>
  output(`git -C ${path} worktree list --porcelain`);

/** What a Node holds: the processes below it by identity, its Session temporary entries and its Projects' worktrees, main checkouts included. @param {Soak} soak @param {Actor} actor @param {ReadonlyArray<ProcessRow>} rows @returns {Promise<Holdings>} */
const holdingsOf = async (soak, actor, rows) => {
  const pid = runningPid(soak, actor.node);
  const below = pid === undefined ? [] : stress.descendantPids(rows, [pid]);
  const inside = rows.filter((row) => below.includes(row.pid));
  const lists = await Promise.all(actor.projects.map(worktreeList));
  const directories = directoriesOf(soak, actor.node);
  const temporary = isolation.profileTemporaryDirectory(directories);
  return {
    descendants: new Set(inside.map((row) => stress.identityOf(row))),
    tempEntries: entriesOf(temporary),
    worktrees: lists.join("\n").match(/^worktree /gmu)?.length ?? 0,
  };
};

/** The lines after a header, or undefined when the read failed. @param {string | undefined} listed */
const rowsOf = (listed) =>
  listed === undefined ? undefined : listed.trim().split("\n").length - 1;

/** One Node's process, files, storage and status; notes the processes below it. @param {Context} context @param {number} pid */
const readings = async ({ actor, run, soak }, pid) => {
  const directories = directoriesOf(soak, actor.node);
  const database = join(directories.state, "maia.sqlite");
  const flag = process.platform === "darwin" ? "-M" : "-L";
  const [rows, threads, fds, status] = await Promise.all([
    processTable(),
    output(`ps ${flag} -p ${String(pid)}`),
    output(`lsof -n -P -p ${String(pid)}`),
    run("node status"),
  ]);
  const held = await holdingsOf(soak, actor, rows);
  held.descendants.forEach((identity) => soak.seenBelow.add(identity));
  const read = (/** @type {string} */ key) => pick(status.value, key);
  return {
    ...held,
    dbBytes: sizeOf(database),
    descendants: held.descendants.size,
    fds: rowsOf(fds),
    lifecycle: read("lifecycle"),
    pid,
    processResources: read("processResources"),
    rssBytes: rows.find((row) => row.pid === pid)?.rssBytes,
    runtimeEntries: entriesOf(directories.runtime),
    storage: read("storage"),
    threads: rowsOf(threads),
    walBytes: sizeOf(`${database}-wal`),
  };
};

/** The calls of a Node's actor since a time, without the soak's own. @param {Soak} soak @param {string} node @param {number} [since] */
const ownCalls = (soak, node, since = 0) =>
  soak.records.filter(
    (each) =>
      each.node === node &&
      !ownActions.has(each.action) &&
      Date.parse(each.t) >= since,
  );

/** Raises what a sample calls for, each once: stuck turns, growth of the Node's process, worktrees beyond the allowance. @param {Soak} soak @param {Actor} actor @param {Readonly<{ pid: number; stuck: ReadonlyArray<Readonly<{ turnId: string }>>; worktrees: number }>} found */
const warnings = (soak, actor, { pid, stuck, worktrees }) => {
  const node = actor.node.name;
  /** @type {(key: string, alert: Readonly<Record<string, unknown> & { kind: string }>) => void} */
  const warn = (key, alert) => {
    raise(soak, { node, severity: "warn", ...alert }, `${node}:${key}`);
  };
  stuck.forEach((turn) => {
    warn(`stuck:${turn.turnId}`, { kind: "stuck-turn", ...turn });
  });
  rules.growthFindings(actor.history).forEach((each) => {
    warn(`${each.kind}:${String(pid)}:${each.metric}`, each);
  });
  const excess = excessOf(actor, worktrees);
  const leak = { excess, kind: "worktree-leak" };
  if (excess > 0) warn(`worktrees:${String(worktrees)}`, leak);
};

/** One health sample of one Node, unless a fault holds it. @param {Soak} soak @param {Actor} actor @param {number} since */
const sampleNode = async (soak, actor, since) => {
  if (soak.faultActive.has(actor.node.name)) return;
  await noteProcess(soak, actor);
  const { history, node, pid, sessions, turnEnds, turns } = actor;
  if (pid === undefined) return;
  const context = contextOf(soak, actor, "sample");
  const read = await readings(context, pid);
  await settleTurns(context);
  const isLive = (/** @type {Turn} */ turn) =>
    sessions.get(turn.sessionId)?.state === "live";
  const live = [...turns].filter(([, turn]) => isLive(turn));
  const stuck = rules.stuckTurns(live, Date.now());
  const actions = rules.actionStats(ownCalls(soak, node.name, since));
  const counts = { stuck: stuck.length, turnEnds: { ...turnEnds } };
  const sample = { actions, node: node.name, ...counts, ...read };
  history.push(append(soak, "health.ndjson", sample));
  warnings(soak, actor, { pid, stuck, worktrees: read.worktrees });
};

/** @type {(key: string, shown: string) => readonly [string, string]} */
const entry = (key, shown) => [key, shown];

/** The processes that outlived a Node, by identity, and those the init process adopted from a lab path; the running Nodes and those the soak stopped are roots. @param {Soak} soak @returns {Promise<ReadonlyMap<string, string>>} */
const suspectsOf = async (soak) => {
  const listing = output("ps -axo pid=,ppid=,command=");
  const [rows, commands] = await Promise.all([processTable(), listing]);
  const pids = soak.actors.map(({ node }) => runningPid(soak, node));
  const roots = [
    ...pids.filter((pid) => pid !== undefined),
    ...soak.formerRoots,
  ];
  const alive = new Set(rows.map((row) => stress.identityOf(row)));
  soak.seenBelow.forEach((identity) => {
    if (!alive.has(identity)) soak.seenBelow.delete(identity);
  });
  const { root } = soak.input;
  const markers = [record.labRoot(root), join(root, "services/node/dist")];
  const strays = rules.strayProcesses(commands ?? "", { markers, roots });
  const orphans = rules.orphansOf(rows, soak.seenBelow, roots);
  const shown = (/** @type {string} */ command) =>
    rules
      .redactMessage(command.replaceAll(root, "<checkout>"), home)
      .slice(0, 200);
  return new Map([
    ...orphans.map((identity) => entry(`orphan:${identity}`, identity)),
    ...strays.map(({ command, pid }) =>
      entry(`stray:${String(pid)}`, shown(command)),
    ),
  ]);
};

/** Samples every Node each minute until the run ends, then raises, once, each suspect two rounds in a row find; a failed round raises an alert. @param {Soak} soak @returns {Promise<void>} */
const runSampler = async (soak) => {
  const since = Date.now();
  await rest(60_000, soak.halt);
  if (soak.halt.aborted) return;
  const sample = async () => {
    await Promise.all(
      soak.actors.map(async (actor) => {
        await locked(actor, () => sampleNode(soak, actor, since));
        await awaitPending(actor);
      }),
    );
    const suspects = await suspectsOf(soak);
    const keys = [...suspects.keys()];
    rules.confirmedSuspects(soak.suspects, keys).forEach((key) => {
      const alert = { kind: "orphan", node: "*", process: suspects.get(key) };
      raise(soak, { ...alert, severity: "error" }, key);
    });
    soak.suspects = new Set(keys);
  };
  await sample().catch(harnessError(soak, "sample"));
  return runSampler(soak);
};

/** Readies one Node while the gateway is idle: the Connection, the Codex approval, the fixture and each `--project`, under a command ID of its Node and path, every Project granted the Connection (a grant made before answers `storage_conflict`). @param {SoakInput} input @param {LabNode} node @param {string} gatewayUrl @returns {ReadonlyArray<Project>} */
const projectsOf = ({ cliSync, options, root }, node, gatewayUrl) => {
  const prepared = stress.prepareNode({ cli: cliSync, gatewayUrl, node, root });
  const fixture = join(record.labRoot(root), node.name, "fixture");
  /** @type {(words: ReadonlyArray<string>, command: string) => unknown} */
  const once = (words, command) => {
    const answer = cliSync(node, [...words, "--command-id", command]);
    const code = pick(answer.value, "error", "code");
    if (answer.status === 0 || code === "storage_conflict") return answer.value;
    const done = words.slice(0, 3).join(" ");
    throw new Error(`Lab Node ${node.name}: ${done} ${failure(answer)}`);
  };
  const register = (/** @type {string} */ given) => {
    const path = resolve(rules.projectPathOf(given, node.name));
    const digest = createHash("sha256").update(path).digest("hex").slice(0, 16);
    const words = ["project", "register", path, "--name", basename(path)];
    const made = once(words, `soak-project-${node.profile}-${digest}`);
    const id = text(pick(made, "result", "result", "projectId"));
    if (id !== undefined) return { id, path };
    throw new Error(`Lab Node ${node.name}: project register gave no ID.`);
  };
  const projects = [
    { id: prepared.projectId, path: fixture },
    ...options.projects.map(register),
  ];
  const grant = `connection grant set ${stress.connectionName} --yes --project`;
  projects.forEach(({ id }) => {
    once([...grant.split(" "), id], `soak-grant-${node.profile}-${id}`);
  });
  return projects;
};

/** A new actor; its Session cap is the smallest of the Node's admission caps and the Connection's, else the Node's default of 2. @param {SoakInput} input @param {LabNode} node @param {number} index @returns {Actor} */
const newActor = (input, node, index) => {
  const ask = (/** @type {string} */ line) =>
    pick(input.cliSync(node, line.split(" ")).value, "result");
  const caps = pick(ask("node status"), "admissionCaps");
  const shown = ask(`connection show ${stress.connectionName}`);
  const connection = pick(shown, "result", "connection");
  const limits = [
    pick(caps, "maximumActiveSessions"),
    pick(caps, "defaultAccountSessions"),
    pick(connection, "maxConcurrentSessions"),
  ].filter((value) => typeof value === "number");
  const cap = limits.length === 0 ? 2 : Math.max(1, Math.min(...limits));
  const connectionId = text(pick(connection, "connectionId"));
  const baseline = { descendants: new Set(), tempEntries: 0, worktrees: 0 };
  const random = rules.seededRandom(input.options.seed + index);
  const books = { ended: new Set(), sessions: new Map(), turns: new Map() };
  const counts = { heldAt: 0, inFlight: 0, ordinal: 0, turnEnds: {} };
  const lock = Promise.resolve();
  const id = connectionId ?? stress.connectionName;
  const parts = { ...books, ...counts, baseline, cap, history: [], lock };
  return { ...parts, connectionId: id, node, projects: [], random };
};

/** Readies the actors, writes the load limit when asked and restarts the Nodes whose value changed, since a Node reads it at start, then takes each Node's baseline. @param {Soak} soak @param {string} gatewayUrl */
const setUp = async (soak, gatewayUrl) => {
  const { actors, input } = soak;
  input.lab.nodes.forEach((node, index) => {
    const projects = projectsOf(input, node, gatewayUrl);
    actors.push({ ...newActor(input, node, index), projects });
  });
  const load = input.options.maxLoadPerCpu;
  const setting = (/** @type {Actor} */ { node }) =>
    writeNodeSetting(node, "max_load_per_cpu", String(load));
  const restarted = load === undefined ? [] : actors.filter(setting);
  await inTurn(restarted, async (actor) => {
    await stopNode(soak, actor, "restart");
    await startAndWait(soak, actor);
  });
  const rows = await processTable();
  await inTurn(actors, async (actor) => {
    actor.baseline = await holdingsOf(soak, actor, rows);
    actor.pid = await pinNode(soak, actor);
  });
  const caps = actors.map(({ cap, node }) => [node.name, cap]);
  const names = restarted.map(({ node }) => node.name);
  return { restarted: names, sessionCaps: Object.fromEntries(caps) };
};

/** Notes a change of the Node's process since the last sample, then stops and archives every Session this run created on it and disables the routine; what fails goes on the unresolved list. @param {Soak} soak @param {Actor} actor */
const cleanUp = async (soak, actor) => {
  const { node, projects, routineId } = actor;
  await noteProcess(soak, actor);
  await awaitPending(actor);
  const context = contextOf(soak, actor, "cleanup");
  if (routineId !== undefined)
    await context.run(`routine disable ${routineId} --yes`);
  const listed = await inTurn(projects, ({ id }) => listSessions(context, id));
  if (listed.includes(false))
    soak.unresolved.push(
      `Lab Node ${node.name}: a Session list failed, so a Session of the run may still run.`,
    );
  await inTurn(sessionsIn(actor, ["live", "stopped"]), async (session) => {
    const missed = await stopAndArchive(context, session);
    const where = `Session ${session.id} on Lab Node ${node.name}`;
    if (missed !== undefined)
      soak.unresolved.push(`${where} was not ${missed}.`);
  });
};

/** @param {Leftover} left */
const isClean = ({ processes, tempEntries, worktrees }) =>
  processes.length + tempEntries + worktrees === 0;

/** What one Node holds beyond its baseline. @param {Soak} soak @param {Actor} actor @param {ReadonlyArray<ProcessRow>} rows @returns {Promise<Leftover>} */
const leftOn = async (soak, actor, rows) => {
  const now = await holdingsOf(soak, actor, rows);
  const { descendants, tempEntries } = actor.baseline;
  const processes = [...now.descendants].filter(
    (each) => !descendants.has(each),
  );
  const extra = Math.max(0, now.tempEntries - tempEntries);
  const worktrees = excessOf(actor, now.worktrees);
  return { processes, tempEntries: extra, worktrees };
};

/** Waits up to a minute for each Node to come back to its baseline, then raises what remains. @param {Soak} soak */
const settleLeftovers = async (soak) => {
  /** @type {Record<string, Leftover>} */
  const found = {};
  await record.until(async () => {
    const rows = await processTable();
    await inTurn(soak.actors, async (actor) => {
      found[actor.node.name] = await leftOn(soak, actor, rows);
    });
    return Object.values(found).every((left) => isClean(left));
  }, 60_000);
  Object.entries(found).forEach(([node, left]) => {
    const alert = { kind: "leftover", node, severity: "error" };
    if (!isClean(left)) raise(soak, { ...alert, ...left });
  });
  return found;
};

/** The run's folder: `--out`, new or empty, or one under `.artifacts`. @param {SoakInput} input @param {string} run */
const runDirectory = ({ options, root }, run) => {
  const { out } = options;
  const directory = resolve(out ?? join(root, ".artifacts/lab/soak", run));
  if (out === undefined) record.makeDirectory(root, directory);
  else if (entriesOf(directory) > 0) {
    throw new Error(
      `--out ${directory} is not empty; give each run its own folder.`,
    );
  } else fs.mkdirSync(directory, { mode: 0o700, recursive: true });
  return directory;
};

/** Runs the actors, the sampler and the faults until the time ends or the run halts, then cleans up on every Node. @param {Soak} soak @param {AbortController} ending */
const load = async (soak, ending) => {
  const startedAt = Date.now();
  const { faults, minutes } = soak.input.options;
  const timer = globalThis.setTimeout(() => {
    ending.abort();
  }, minutes * 60_000);
  const scheduled = inTurn(faults, async (fault) => {
    await rest(startedAt + fault.minute * 60_000 - Date.now(), soak.halt);
    if (!soak.halt.aborted) await runFault(soak, fault);
  });
  const actors = soak.actors.map((actor) => runActor(soak, actor));
  const cleanAll = () =>
    inTurn(soak.actors, (actor) =>
      cleanUp(soak, actor).catch((/** @type {unknown} */ error) => {
        const message = rules.redactMessage(stress.messageOf(error), home);
        const failed = `Lab Node ${actor.node.name}: cleanup failed`;
        soak.unresolved.push(`${failed}: ${message}`);
      }),
    );
  const ended = await Promise.allSettled([
    ...actors,
    runSampler(soak),
    scheduled,
  ]);
  globalThis.clearTimeout(timer);
  ending.abort();
  await cleanAll();
  const thrown = ended.find((each) => each.status === "rejected");
  if (thrown !== undefined) throw thrown.reason;
};

/** @param {Soak} soak @param {string} [node] */
const alertsOf = (soak, node) => {
  const own = soak.alerts.filter((each) =>
    [each.node, undefined].includes(node),
  );
  return rules.tally(own.map(({ kind }) => String(kind)));
};

/** One Node's numbers: its own calls, turn ends, alerts and the first, last and peak of each reading. @param {Soak} soak @param {Actor} actor @returns {NodeSummary} */
const nodeSummary = (soak, { history, node, turnEnds }) => {
  const span = (/** @type {string} */ metric) => {
    const all = history.map((sample) => sample[metric]);
    const values = all.filter((value) => typeof value === "number");
    const [first = 0, last = 0] = [values[0], values.at(-1)];
    return values.length === 0 ? [] : [first, last, Math.max(...values)];
  };
  const metrics = ["rssBytes", "fds", "threads", "dbBytes", "walBytes"];
  const readings = Object.fromEntries(
    metrics.map((each) => [each, span(each)]),
  );
  const actions = rules.actionStats(ownCalls(soak, node.name));
  const alerts = alertsOf(soak, node.name);
  return { actions, alerts, name: node.name, readings, turnEnds };
};

/** Writes summary.json; the run fails on an interrupt, an unresolved Session, an error alert or a failed call. @param {Soak} soak @param {Readonly<Record<string, unknown>>} parts @returns {SoakResult} */
const finish = (soak, parts) => {
  const { actors, alerts, directory, input, run, unresolved } = soak;
  const interrupted = input.signal?.aborted === true;
  const nodes = actors.map((actor) => nodeSummary(soak, actor));
  const ended = { finishedAt: new Date().toISOString(), interrupted };
  const summary = { ...parts, ...ended, alerts: alertsOf(soak), nodes, run };
  const body = `${JSON.stringify({ ...summary, unresolved }, undefined, 2)}\n`;
  record.writeLeaf(join(directory, "summary.json"), body, false);
  const errors = alerts.some(({ severity }) => severity === "error");
  const failures = nodes.flatMap(({ actions }) =>
    Object.keys(actions.failures),
  );
  const failed = interrupted || unresolved.length + failures.length > 0;
  return {
    directory,
    failed: failed || errors,
    summary: { ...summary, unresolved },
  };
};

/** @param {SoakInput} input @param {string} run @param {AbortSignal} halt @returns {Soak} */
const newSoak = (input, run, halt) => {
  const marks = { faultActive: new Set(), noticed: new Set() };
  const pids = { formerRoots: new Set(), plannedPids: new Set() };
  const processes = { seenBelow: new Set(), suspects: new Set() };
  const lists = { actors: [], alerts: [], records: [], unresolved: [] };
  const directory = runDirectory(input, run);
  const state = { directory, faultsHalted: false, startedAt: Date.now() };
  return {
    ...marks,
    ...pids,
    ...processes,
    ...lists,
    ...state,
    halt,
    input,
    run,
  };
};

/**
 * Runs the soak on the running lab Nodes and writes, to `--out` or
 * `.artifacts/lab/soak/<run>/`: manifest.json, actions.ndjson, turns.ndjson,
 * health.ndjson, alerts.ndjson, faults.ndjson and summary.json.
 * @param {SoakInput} input
 */
export const runSoak = async (input) => {
  const ending = new globalThis.AbortController();
  const signals = [ending.signal, ...(input.signal ? [input.signal] : [])];
  const startedAt = new Date().toISOString();
  const run = stress.runIdOf(startedAt);
  const soak = newSoak(input, run, globalThis.AbortSignal.any(signals));
  const { gatewayPort, lab, options: given, root } = input;
  const git = { arguments: ["rev-parse", "HEAD"], cwd: root };
  const commit = runRepositoryGit(git).stdout.trim();
  const options = { ...given, out: undefined, projects: given.projects.length };
  const nodes = lab.nodes.map(({ name, profile }) => ({ name, profile }));
  const manifest = { commit, nodes, options, run, scenario: "soak", startedAt };
  writeManifest(soak.directory, { ...manifest, schemaVersion: 2 });
  const { value } = await stress.withGateway(gatewayPort, async (url) => {
    const setup = await setUp(soak, url);
    await load(soak, ending);
    return { leftovers: await settleLeftovers(soak), setup };
  });
  return finish(soak, value);
};

/** The run: one line per Node with its calls, readings as first, last and peak, and turn ends; then the alerts and what stays unresolved. @param {SoakResult} result */
export const describeSoak = ({ directory, summary }) => {
  const { alerts, interrupted, leftovers, nodes, run, unresolved } = summary;
  const title = `Soak ${run}${interrupted ? ", interrupted" : ""}. Evidence: ${directory}`;
  const lines = nodes.map(({ actions, name, readings, turnEnds }) => {
    const shown = JSON.stringify({ ...actions, readings, turnEnds });
    return `Node ${name}: ${shown}`;
  });
  const left = `leftovers: ${JSON.stringify(leftovers)}`;
  const end = `Alerts: ${JSON.stringify(alerts)}; ${left}`;
  return [title, ...lines, end, ...unresolved].join("\n");
};
