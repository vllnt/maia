import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { Readable, Writable } from "node:stream";
import { setTimeout } from "node:timers";

import { agent, ndJsonStream, RequestError } from "@agentclientprotocol/sdk";

/**
 * Maia's own ACP agent for tests (H4): a small script that speaks the Agent
 * Client Protocol on stdio through the official SDK's agent side, so tests
 * of the generic adapter need no vendor CLI. It reads no credential, opens
 * no connection and calls no model. Its answer follows the prompt:
 *
 * - `ask [kind]`: runs one tool call of that ACP tool kind (`read` by
 *   default, no kind for `none`) behind a permission request, then
 *   reports the client's choice (`allowed`, `rejected` or `cancelled`);
 * - `wait`: runs until the client cancels the turn or steers it;
 * - `leave`: switches the session out of `read`, then waits;
 * - `repeat <n>`: answers with `é` repeated `n` times;
 * - anything else: answers `stub: <prompt>`.
 *
 * Each session offers the modes `default`, where it starts, and `read`.
 * `--no-modes` offers none, `--refuse-mode` refuses `session/set_mode`, and
 * `--ignore-cancel` keeps a turn running after `session/cancel`, and
 * `--slow-cancel` ends it a second later with its answer instead of a cancel.
 * `--signed-out` answers `authenticate` and `session/new` with ACP's
 * authentication error, as a CLI with no cached sign-in does.
 * `--no-load-session` declares that the agent cannot load a recorded session.
 * `--exit-on-prompt` ends the process when a turn starts, as a crashed CLI
 * does. `--steer` serves `_stub/steer`, which takes input into the running
 * turn. The stub keeps its sessions in `acp-stub-sessions.json` under
 * `TMPDIR`, so a restarted stub loads the session a resume names and replays
 * its history first.
 */

const exitOnPrompt = process.argv.includes("--exit-on-prompt");
const ignoreCancel = process.argv.includes("--ignore-cancel");
const noModes = process.argv.includes("--no-modes");
const refuseMode = process.argv.includes("--refuse-mode");
const slowCancel = process.argv.includes("--slow-cancel");
const signedOut = process.argv.includes("--signed-out");
const steerable = process.argv.includes("--steer");
const store = join(tmpdir(), "acp-stub-sessions.json");

/** @type {Map<string, string>} */
const currentModes = new Map();

/** @param {string} sessionId */
const modesOf = (sessionId) => {
  if (noModes) return {};
  if (!currentModes.has(sessionId)) currentModes.set(sessionId, "default");
  return {
    modes: {
      availableModes: [
        { id: "default", name: "Default" },
        { id: "read", name: "Read" },
      ],
      currentModeId: currentModes.get(sessionId) ?? "default",
    },
  };
};

/** @returns {Record<string, string[]>} */
const readSessions = () =>
  existsSync(store)
    ? /** @type {Record<string, string[]>} */ (
        JSON.parse(readFileSync(store, "utf8"))
      )
    : {};

/** @param {Record<string, string[]>} sessions */
const writeSessions = (sessions) => {
  writeFileSync(store, JSON.stringify(sessions), { mode: 0o600 });
};

/** @typedef {{ cancelled: boolean; steered: string[]; wake: () => void; woken: Promise<void> }} Turn */

/** @type {Map<string, Turn>} */
const running = new Map();

/** @returns {Turn} */
const makeTurn = () => {
  /** @type {PromiseWithResolvers<void>} */
  const { promise, resolve } = Promise.withResolvers();
  return { cancelled: false, steered: [], wake: resolve, woken: promise };
};

/** @typedef {import("@agentclientprotocol/sdk").AgentContext} Client */

/** @param {Client} client @param {string} sessionId @param {string} text */
const say = (client, sessionId, text) =>
  client.notify("session/update", {
    sessionId,
    update: {
      content: { text, type: "text" },
      sessionUpdate: "agent_message_chunk",
    },
  });

/** @type {readonly import("@agentclientprotocol/sdk").ToolKind[]} */
const KINDS = [
  "read",
  "edit",
  "delete",
  "move",
  "search",
  "execute",
  "think",
  "fetch",
  "switch_mode",
  "other",
];

/**
 * The tool call `ask` runs, of the kind the prompt names; any other word,
 * such as `none`, names no kind.
 * @param {string} name
 * @returns {import("@agentclientprotocol/sdk").ToolCall}
 */
const toolOf = (name) => {
  const kind = KINDS.find((known) => known === name);
  return {
    ...(kind === undefined ? {} : { kind }),
    rawInput: { command: "stub-command" },
    title: "Run stub-command",
    toolCallId: "stub-call-1",
  };
};

/**
 * @param {Client} client @param {string} sessionId
 * @param {import("@agentclientprotocol/sdk").ToolCall} tool
 */
const requestPermission = (client, sessionId, tool) =>
  client.request("session/request_permission", {
    options: [
      { kind: "allow_once", name: "Allow once", optionId: "allow" },
      { kind: "allow_always", name: "Always allow", optionId: "always" },
      { kind: "reject_once", name: "Reject", optionId: "reject" },
    ],
    sessionId,
    toolCall: tool,
  });

/** @param {import("@agentclientprotocol/sdk").RequestPermissionOutcome} outcome */
const choiceOf = (outcome) => {
  if (outcome.outcome === "cancelled") return "cancelled";
  return outcome.optionId === "reject" ? "rejected" : "allowed";
};

/** @param {Client} client @param {string} sessionId @param {string} kind */
const askAndRun = async (client, sessionId, kind) => {
  const tool = toolOf(kind);
  await client.notify("session/update", {
    sessionId,
    update: { ...tool, sessionUpdate: "tool_call", status: "pending" },
  });
  const { outcome } = await requestPermission(client, sessionId, tool);
  const choice = choiceOf(outcome);
  await client.notify("session/update", {
    sessionId,
    update: {
      content: [{ content: { text: choice, type: "text" }, type: "content" }],
      sessionUpdate: "tool_call_update",
      status: choice === "allowed" ? "completed" : "failed",
      toolCallId: tool.toolCallId,
    },
  });
  return choice;
};

/** @param {Client} client @param {string} sessionId @param {string} modeId */
const switchMode = (client, sessionId, modeId) => {
  currentModes.set(sessionId, modeId);
  return client.notify("session/update", {
    sessionId,
    update: { currentModeId: modeId, sessionUpdate: "current_mode_update" },
  });
};

/** @param {{ client: Client; sessionId: string; text: string; turn: Turn }} input */
const answerOf = async ({ client, sessionId, text, turn }) => {
  if (text === "ask") return askAndRun(client, sessionId, "read");
  if (text.startsWith("ask "))
    return askAndRun(client, sessionId, text.slice(4));
  if (text.startsWith("repeat ")) return "é".repeat(Number(text.slice(7)));
  if (text === "leave") await switchMode(client, sessionId, "default");
  else if (text !== "wait") return `stub: ${text}`;
  await turn.woken;
  return `steered: ${turn.steered.join(" ")}`;
};

/** @param {string} sessionId @param {string} answer */
const record = (sessionId, answer) => {
  const sessions = readSessions();
  writeSessions({
    ...sessions,
    [sessionId]: [...(sessions[sessionId] ?? []), answer],
  });
};

/** @param {Client} client @param {import("@agentclientprotocol/sdk").PromptRequest} params */
const prompt = async (client, { prompt: blocks, sessionId }) => {
  const text = blocks
    .flatMap((block) => (block.type === "text" ? [block.text] : []))
    .join("");
  const turn = makeTurn();
  running.set(sessionId, turn);
  try {
    const answer = await answerOf({ client, sessionId, text, turn });
    if (turn.cancelled) return { stopReason: "cancelled" };
    await say(client, sessionId, answer);
    record(sessionId, answer);
    return { stopReason: "end_turn" };
  } finally {
    running.delete(sessionId);
  }
};

/** A crashed CLI: the process ends by signal and the turn never answers. */
const crash = () => {
  process.kill(process.pid, "SIGKILL");
  return new Promise((resolve) => setTimeout(resolve, 60_000));
};

const app = agent({ name: "maia-acp-stub" })
  .onRequest("initialize", () => ({
    agentCapabilities: {
      loadSession: !process.argv.includes("--no-load-session"),
    },
    agentInfo: { name: "maia-acp-stub", version: "1.0.0" },
    authMethods: [{ id: "cached_token", name: "Cached sign-in" }],
    protocolVersion: 1,
  }))
  .onRequest("authenticate", () => {
    if (signedOut) throw RequestError.authRequired();
    return {};
  })
  .onRequest("session/new", () => {
    if (signedOut) throw RequestError.authRequired();
    const sessions = readSessions();
    const sessionId = `stub-session-${String(Object.keys(sessions).length + 1)}`;
    writeSessions({ ...sessions, [sessionId]: [] });
    return { sessionId, ...modesOf(sessionId) };
  })
  .onRequest("session/set_mode", async ({ client, params }) => {
    if (refuseMode) throw RequestError.invalidParams();
    await switchMode(client, params.sessionId, params.modeId);
    return {};
  })
  .onRequest("session/load", async ({ client, params }) => {
    const history = readSessions()[params.sessionId];
    if (history === undefined)
      throw RequestError.sessionNotFound(params.sessionId);
    await history.reduce(
      (previous, text) =>
        previous.then(() => say(client, params.sessionId, text)),
      Promise.resolve(),
    );
    return modesOf(params.sessionId);
  })
  .onNotification("session/cancel", ({ params }) => {
    const turn = running.get(params.sessionId);
    if (turn === undefined || ignoreCancel) return;
    if (slowCancel) {
      setTimeout(turn.wake, 1000);
      return;
    }
    turn.cancelled = true;
    turn.wake();
  })
  .onRequest("session/prompt", ({ client, params }) =>
    exitOnPrompt ? crash() : prompt(client, params),
  );

if (steerable)
  app.onRequest(
    "_stub/steer",
    (parameters) =>
      /** @type {{ sessionId: string; text: string }} */ (parameters),
    ({ params }) => {
      const turn = running.get(params.sessionId);
      if (turn === undefined) throw RequestError.invalidParams();
      turn.steered.push(params.text);
      turn.wake();
      return { status: "queued" };
    },
  );

app.connect(
  ndJsonStream(Writable.toWeb(process.stdout), Readable.toWeb(process.stdin)),
);
