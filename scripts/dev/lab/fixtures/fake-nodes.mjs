import { mkdirSync, mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout } from "node:timers";

import {
  initializeFixtureRepository,
  runIsolatedGit,
} from "../../../lib/process.mjs";
import { pick } from "../nodes/json.mjs";

/**
 * In-memory lab Nodes for the stress tests. They take the gateway from
 * `login`, send each Session's prompt to it the way Codex does, and answer the
 * CLI like the real Node; a `Behavior` makes one part misbehave on cue. With
 * `commitGate`, the CLI fails at once (with `lostAnswer`, or as a killed CLI)
 * and the Node commits the Session when the gate opens, as a Node does after
 * its client disconnected.
 */

/**
 * @typedef {Readonly<{
 *   afterStop?: string; answerCreate?: "lost" | "partial"; beforeAnswer?: (session: Session) => Promise<void>;
 *   commitGate?: () => Promise<void>; connection?: (baseUrl: string) => unknown; holdWait?: boolean; lostAnswer?: (commandId: string) => import("../nodes/cli.mjs").CliResult; onCreate?: (created: number) => void;
 *   onReceipt?: (commandId: string) => void; onStop?: (session: Session) => Promise<void>;
 *   onWait?: (session: Session) => void; receiptStatus?: number; rejectWait?: (message: string) => boolean;
 *   saturated?: boolean; stopStatus?: number; waitWithoutTurn?: boolean
 * }>} Behavior
 */
/** @typedef {{ aborter: AbortController; code?: string; commandId: string; id: string; message: string; node: string; settled?: Promise<unknown>; state: string; stopped: boolean; usage?: unknown }} Session */
/** @typedef {Readonly<{ behavior: Behavior; calls: Array<ReadonlyArray<string>>; commands: Map<string, Session>; sessions: Map<string, Session>; urls: Map<string, string> }>} World */
/** @typedef {Readonly<{ arguments_: ReadonlyArray<string>; node: string; options?: import("../nodes/cli.mjs").CliOptions | undefined }>} Request */
/** @typedef {Readonly<{ calls: Array<ReadonlyArray<string>>; cli: import("../nodes/cli.mjs").Cli; cliAsync: import("../nodes/cli.mjs").CliAsync; commands: Map<string, Session>; sessions: Map<string, Session>; urls: Map<string, string> }>} Fake */

/** The process IDs of the two fake Nodes. */
export const roots = [100, 101];

/** @param {unknown} result */
export const ok = (result) => ({
  status: 0,
  value: { ok: true, result: { command: "test", result } },
});

/** @param {number} status @param {string} code */
export const refusal = (status, code) => ({
  status,
  value: { error: { code, message: "refused", retryable: false }, ok: false },
});

/** A barrier a test holds a fake Node at until it calls `resolve`. */
export const barrier = () =>
  /** @type {PromiseWithResolvers<void>} */ (Promise.withResolvers());

/** @param {ReadonlyArray<{ stopped: boolean }>} sessions */
export const everyStopped = (sessions) =>
  sessions.every((entry) => entry.stopped);

/** What the gateway made of a Session's prompt, the way Codex reads it. @param {Session} session @param {Response} response */
const settle = async (session, response) => {
  if (response.status !== 200) {
    Object.assign(session, { code: "provider_unavailable", state: "failed" });
    return;
  }
  const body = await response.text();
  const data = /event: response\.completed\ndata: (.*)\n/u.exec(body)?.[1];
  if (data === undefined) {
    Object.assign(session, { code: "runtime_failed", state: "failed" });
    return;
  }
  const completed = /** @type {unknown} */ (JSON.parse(data));
  Object.assign(session, {
    state: "completed",
    usage: {
      inputTokens: pick(completed, "response", "usage", "input_tokens"),
      outputTokens: pick(completed, "response", "usage", "output_tokens"),
    },
  });
};

/** @param {World} world @param {Readonly<{ commandId: string; message: string; node: string }>} create */
const startSession = (world, { commandId, message, node }) => {
  /** @type {Session} */
  const session = {
    aborter: new globalThis.AbortController(),
    commandId,
    id: `session_${String(world.sessions.size + 1)}`,
    message,
    node,
    state: "running",
    stopped: false,
  };
  session.settled = globalThis
    .fetch(`${world.urls.get(node) ?? ""}/v1/responses`, {
      body: JSON.stringify({ input: message }),
      method: "POST",
      signal: session.aborter.signal,
    })
    .then((response) => settle(session, response))
    .catch(() => {
      Object.assign(session, { aborted: true });
    });
  world.sessions.set(session.id, session);
  world.commands.set(commandId, session);
  world.behavior.onCreate?.(world.sessions.size);
  return session;
};

/** @param {Behavior} behavior @param {Session} session */
const waited = (behavior, session) => {
  const turn = { id: `turn_${session.id}`, state: session.state };
  if (session.state === "running") {
    const turns = behavior.waitWithoutTurn === true ? [] : [turn];
    return { status: 74, value: ok({ satisfied: false, turns }).value };
  }
  const failure = session.code === undefined ? {} : { code: session.code };
  return {
    status: session.state === "failed" ? 70 : 0,
    value: ok({ turns: [{ ...turn, failure }] }).value,
  };
};

/** A wait ends with the Session's turn, at the stalled turn's deadline, or when the run aborts it, the way a killed CLI process does; `holdWait` leaves the abort as the one way out. @param {World} world @param {Session} session @param {import("../nodes/cli.mjs").CliOptions | undefined} options @returns {Promise<import("../nodes/cli.mjs").CliResult>} */
const waitFor = (world, session, options) =>
  new Promise((resolve) => {
    const answer = () => {
      resolve(waited(world.behavior, session));
    };
    const abort = () => {
      resolve(refusal(1, "cli_abort_err"));
    };
    if (world.behavior.holdWait !== true) {
      void session.settled?.then(answer);
      if (session.message.includes("maia-stress-fail=timeout")) {
        setTimeout(answer, 30);
      }
    }
    if (options?.signal?.aborted === true) abort();
    options?.signal?.addEventListener("abort", abort, { once: true });
    world.behavior.onWait?.(session);
  });

/** @param {World} world @param {Session} session */
const turnShown = (world, session) =>
  ok({
    turn: {
      state:
        session.stopped && session.state === "running"
          ? (world.behavior.afterStop ?? "outcome-unknown")
          : session.state,
      tokenUsage: session.usage,
    },
  });

/** @param {World} world @param {Session} session */
const stopped = async ({ behavior }, session) => {
  await behavior.onStop?.(session);
  if (behavior.stopStatus !== undefined) {
    return refusal(behavior.stopStatus, "stale_revision");
  }
  session.stopped = true;
  session.aborter.abort();
  return ok({ revision: "8", sessionId: session.id, state: "stopped" });
};

/** The CLI's answer to a create that the Node carried out. @param {World} world @param {Session} session */
const createdAnswer = ({ behavior }, session) => {
  if (behavior.answerCreate === "lost") return refusal(1, "cli_abort_err");
  const item =
    behavior.answerCreate === "partial"
      ? { sessionId: session.id, stage: "unknown" }
      : { sessionId: session.id, stage: "sent", turnId: `turn_${session.id}` };
  return behavior.answerCreate === "partial"
    ? { status: 76, value: { ...ok({ items: [item] }).value, ok: false } }
    : ok({ items: [item] });
};

/** @param {World} world @param {Request} request @returns {Promise<import("../nodes/cli.mjs").CliResult>} */
const createCommand = async (world, { arguments_, node }) => {
  if (world.behavior.saturated === true) return refusal(75, "saturated");
  const message = arguments_[arguments_.indexOf("--message") + 1] ?? "";
  const commandId = arguments_[arguments_.indexOf("--command-id") + 1] ?? "";
  const { commitGate, lostAnswer } = world.behavior;
  if (commitGate !== undefined) {
    void commitGate().then(() =>
      startSession(world, { commandId, message, node }),
    );
    return lostAnswer?.(commandId) ?? refusal(1, "cli_abort_err");
  }
  const session = startSession(world, { commandId, message, node });
  await world.behavior.beforeAnswer?.(session);
  return createdAnswer(world, session);
};

/** @param {World} world @param {Request} request @returns {Promise<import("../nodes/cli.mjs").CliResult>} */
const sessionCommand = async (world, request) => {
  const { arguments_, options } = request;
  if (arguments_[1] === "create") return createCommand(world, request);
  const id =
    arguments_.find((argument) => argument.startsWith("session_")) ?? "";
  const turnId =
    arguments_.find((argument) => argument.startsWith("turn_")) ?? "";
  const session = world.sessions.get(id || turnId.replace("turn_", ""));
  if (session === undefined) return refusal(1, "not_found");
  if (arguments_[2] === "wait") {
    if (world.behavior.rejectWait?.(session.message) === true) {
      throw new Error("wait broke");
    }
    return waitFor(world, session, options);
  }
  if (arguments_[2] === "show") return turnShown(world, session);
  if (arguments_[1] === "show") return ok({ session: { revision: "7" } });
  return stopped(world, session);
};

/** The receipt of a command ID, the way `receipt show` answers. @param {World} world @param {string} commandId */
const receiptShown = ({ behavior, commands }, commandId) => {
  behavior.onReceipt?.(commandId);
  if (behavior.receiptStatus !== undefined) {
    return refusal(behavior.receiptStatus, "node_unavailable");
  }
  const session = commands.get(commandId);
  return session === undefined
    ? refusal(66, "resource_not_found")
    : ok({
        method: "receipt.get",
        receipt: { target: { id: session.id, type: "session" } },
      });
};

/** @param {World} world @param {string} node */
const connectionShown = ({ behavior, urls }, node) => {
  const baseUrl = urls.get(node) ?? "";
  return ok({
    connection: behavior.connection?.(baseUrl) ?? {
      executor: "gateway",
      gateway: { baseUrl },
      name: "lab-stress",
      state: "enabled",
    },
  });
};

/** @param {World} world @param {Request} request */
const syncCommand = (world, { arguments_, node, options }) => {
  const word = arguments_.slice(0, 2).join(" ");
  if (word === "connection show") return connectionShown(world, node);
  if (word === "receipt show") {
    return receiptShown(world, arguments_[2] ?? "");
  }
  if (word === "login gateway") {
    world.urls.set(
      node,
      arguments_[arguments_.indexOf("--base-url") + 1] ?? "",
    );
    return options?.input === undefined ? refusal(1, "no_key") : ok({});
  }
  if (word === "integration status") {
    return ok({ items: [{ authorizationAvailable: true }] });
  }
  return ok({ projectId: `p_${node}` });
};

/** @param {Behavior} [behavior] @returns {Fake} */
export const fakeNodes = (behavior = {}) => {
  /** @type {World} */
  const world = {
    behavior,
    calls: [],
    commands: new Map(),
    sessions: new Map(),
    urls: new Map(),
  };
  return {
    calls: world.calls,
    cli: (node, arguments_, options) => {
      world.calls.push(arguments_);
      return syncCommand(world, { arguments_, node: node.name, options });
    },
    cliAsync: (node, arguments_, options) => {
      world.calls.push(arguments_);
      return arguments_[0] === "session"
        ? sessionCommand(world, { arguments_, node: node.name, options })
        : Promise.resolve(
            syncCommand(world, { arguments_, node: node.name, options }),
          );
    },
    commands: world.commands,
    sessions: world.sessions,
    urls: world.urls,
  };
};

/** @param {number} pid @param {number} ppid @param {string} [started] */
export const row = (pid, ppid, started = "t0") => ({
  cpuMilliseconds: 100,
  pid,
  ppid,
  rssBytes: 50_000_000,
  started,
});

/** The two Nodes at rest, children of init. */
export const resting = roots.map((pid) => row(pid, 1));

/** A host that runs nothing but the Nodes; `rows` and `listeners` change what `ps` and `lsof` show. @param {Readonly<{ listeners?: (pids: ReadonlyArray<number>) => ReadonlyArray<string>; rows?: () => ReadonlyArray<import("../scenarios/stress.mjs").ProcessRow> }>} [host] @returns {import("../scenarios/stress.mjs").System} */
export const quietSystem = ({
  listeners = () => [],
  rows = () => resting,
} = {}) => ({
  listeners,
  processes: rows,
});

/** A git repository to run in, in a new private temporary folder that the caller removes with its parent; the lab refuses a checkout right under a folder anyone can write, such as /tmp. */
export const temporaryRepository = () => {
  const root = join(
    realpathSync(mkdtempSync(join(tmpdir(), "maia-stress-"))),
    "repo",
  );
  mkdirSync(root);
  initializeFixtureRepository(root);
  runIsolatedGit({
    arguments: ["commit", "--allow-empty", "--quiet", "-m", "Root"],
    cwd: root,
  });
  return root;
};
