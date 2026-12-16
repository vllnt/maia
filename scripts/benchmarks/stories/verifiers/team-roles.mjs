import process from "node:process";

import { runCommand } from "../../../lib/process.mjs";
import {
  allReceipts,
  expect,
  read,
  run,
  unsupported,
  verify,
} from "../verify.mjs";

/**
 * Team members and roles, on a set-up Node with no bot: the local person
 * adds a `reader` bot and an `operator` bot through the public CLI, each
 * after a preview, and each bot reaches the Node's MCP endpoint with its
 * own token. The runner names the Node's loopback origin
 * (`MAIA_BENCH_NODE_ORIGIN`); `curl` (`MAIA_BENCH_CURL`) makes each MCP
 * call, with the token on its standard input, never in its arguments.
 *
 * 1. Each preview changes nothing. Each confirmation adds one bot with its
 *    role and one receipt that names the bot and the person as its actor.
 * 2. The reader's token works for what its role allows: it lists no tool
 *    that changes something, and its `project_list` call answers the
 *    Projects the CLI lists.
 * 3. The reader's call to `node_update_pause` fails as a tool outside its
 *    list. The operator's call, the same tool with the same input, answers
 *    a confirmation request for the person, so the role decides between
 *    the two. Neither call runs anything or writes a receipt; the
 *    operator's waits in the person's inbox under its name.
 * 4. The person revokes the reader, with a receipt. The reader's token then
 *    fails with 401, while the operator's still lists its tools.
 *
 * @typedef {import("../verify.mjs").Receipt} Receipt
 * @typedef {Readonly<{ id: string; name: string; role: string; token: string }>} Bot
 * @typedef {Readonly<{ name: string; principalId: string; revokedAt?: string; role: string; state: string }>} Principal
 * @typedef {Readonly<{ change: Readonly<{ kind: string; name?: string; principalId?: string; role?: string }>; commandId: string; method: string }>} Preview
 * @typedef {Readonly<{ name: string; principalId: string; receiptId: string; replayed: boolean; role: string; state: string; token?: string }>} Confirmed
 * @typedef {Readonly<{ annotations?: Readonly<{ readOnlyHint?: boolean }>; name: string }>} Tool
 * @typedef {Readonly<{ error?: Readonly<{ code: number; message: string }>; payload?: Readonly<{ error?: Readonly<{ code: string }> }>; result?: Readonly<{ content?: ReadonlyArray<Readonly<{ text: string }>>; isError?: boolean; tools?: ReadonlyArray<Tool> }> }>} Answer an MCP answer, or the Node's refusal before MCP
 * @typedef {Readonly<{ answer?: Answer; http: number }>} Reply
 * @typedef {Readonly<{ method: string; name?: string; parameters?: object }>} Call one MCP message
 * @typedef {Readonly<{ principals: string; receipts: ReadonlyArray<Receipt> }>} Seen the bots and the receipt list
 */

const [READER, OPERATOR] = ["team-reader", "team-operator"];
/** A tool that changes something, which an operator lists and a reader does not. */
const CHANGE = "node_update_pause";
const PROTOCOL = "2026-07-28";
/** What the Node answers a call to a tool outside the bot's list. */
const NOT_LISTED = { code: -32_602, message: `Tool '${CHANGE}' not found` };

/** A variable the runner sets. @param {string} name */
const environment = (name) => process.env[name];

/**
 * A reply in the shape the caller names.
 * @template T @param {ReadonlyArray<string>} arguments_ @returns {T}
 */
const reply = (arguments_) =>
  /** @type {T} */ (/** @type {unknown} */ (read(...arguments_)));

/** The person `context show` names. */
const person = () => {
  /** @type {{ actorId: string }} */
  const { actorId } = reply(["context", "show"]);
  return actorId;
};

/** The bots, as one line, for comparing. */
const principalsLine = () => {
  /** @type {{ principals: ReadonlyArray<Principal> }} */
  const { principals } = reply(["principal", "list"]);
  return principals
    .map(({ name, role, state }) => `${name} ${role} ${state}`)
    .join(", ");
};

/** @returns {Seen} */
const seen = () => ({ principals: principalsLine(), receipts: allReceipts() });

/** The receipts' IDs. @param {ReadonlyArray<Receipt>} receipts */
const idsOf = (receipts) =>
  receipts.map(({ receiptId }) => receiptId).join(",");

/** The bots and the receipt list are still the ones `before` holds. @param {Seen} before @param {string} when */
const unchanged = (before, when) => {
  const now = seen();
  expect(
    now.principals === before.principals,
    `${when}, the bots are [${now.principals}], not [${before.principals}]`,
  );
  expect(
    idsOf(now.receipts) === idsOf(before.receipts),
    `${when}, the Node holds ${String(now.receipts.length)} receipts, not the ${String(before.receipts.length)} it held`,
  );
};

/**
 * A confirmation piped to `principal <verb> --confirm-stdin`, which must
 * succeed. @param {string} verb @param {Preview} preview @returns {Confirmed}
 */
const confirmed = (verb, preview) => {
  const { body, status } = run(
    ["principal", ...verb.split(" "), "--confirm-stdin"],
    JSON.stringify(preview),
  );
  expect(
    status === 0 && body?.ok === true,
    `maia principal ${verb} --confirm-stdin was refused: ${String(body?.error?.code)}`,
  );
  return /** @type {Confirmed} */ (
    /** @type {unknown} */ (body.result.result ?? body.result)
  );
};

/**
 * The confirmation added one receipt, its own, and no other; the receipt
 * succeeded and names the bot and the person as its actor.
 * @param {Seen} before @param {Readonly<{ actor: string; commandId: string; done: Confirmed }>} change
 */
const oneReceipt = (before, { actor, commandId, done }) => {
  const known = new Set(before.receipts.map(({ receiptId }) => receiptId));
  const added = allReceipts().filter(({ receiptId }) => !known.has(receiptId));
  expect(
    added.length === 1 && added[0]?.receiptId === done.receiptId,
    `the confirmation for ${done.name} added ${String(added.length)} receipts, not its one`,
  );
  /** @type {{ receipt: Receipt }} */
  const { receipt } = reply(["receipt", "show", commandId]);
  const { actorId, method, receiptId, state, target } = receipt;
  expect(
    receiptId === done.receiptId &&
      method === "node.principal.confirm" &&
      state === "succeeded" &&
      target.type === "principal" &&
      target.id === done.principalId,
    `the receipt for ${done.name} names ${method} ${state} of ${target.type} ${target.id}`,
  );
  expect(
    actorId === actor,
    `the receipt for ${done.name} names ${String(actorId)} as its actor, not ${actor}`,
  );
};

/**
 * The person's preview of a bot with `role`, which must name that change.
 * @param {string} name @param {string} role @returns {Preview}
 */
const addPreview = (name, role) => {
  /** @type {Preview} */
  const preview = reply([
    "principal",
    "add",
    "bot",
    name,
    "--role",
    role,
    "--dry-run",
  ]);
  const { change, method } = preview;
  expect(
    method === "node.principal.preview" &&
      change.kind === "create" &&
      change.name === name &&
      change.role === role,
    `the preview of ${name} names a ${change.kind} of ${String(change.name)} as ${String(change.role)}`,
  );
  return preview;
};

/**
 * The person previews a bot with `role`, which changes nothing, then
 * confirms it: one new active bot, its token, and one receipt.
 * @param {string} name @param {string} role @param {string} actor
 * @returns {Bot}
 */
const added = (name, role, actor) => {
  const before = seen();
  const preview = addPreview(name, role);
  unchanged(before, `after the preview of ${name}`);
  const done = confirmed("add bot", preview);
  const { principalId, replayed, state, token } = done;
  expect(
    done.name === name &&
      done.role === role &&
      state === "active" &&
      !replayed &&
      typeof token === "string" &&
      token !== "",
    `the confirmation of ${name} added ${done.name} as ${done.role}, ${state}, with${token === undefined ? " no" : ""} token`,
  );
  oneReceipt(before, { actor, commandId: preview.commandId, done });
  return { id: principalId, name, role, token };
};

/**
 * `curl`'s configuration for one MCP message as `bot`: the token travels
 * in it, on `curl`'s standard input. @param {Bot} bot @param {Call} call
 */
const curlConfig = (bot, { method, name, parameters = {} }) => {
  const origin = environment("MAIA_BENCH_NODE_ORIGIN");
  if (origin === undefined) unsupported("the runner names no Node origin");
  const message = {
    id: 1,
    jsonrpc: "2.0",
    method,
    params: {
      ...parameters,
      _meta: {
        ["io.modelcontextprotocol/clientCapabilities"]: {},
        ["io.modelcontextprotocol/protocolVersion"]: PROTOCOL,
      },
    },
  };
  return [
    `url = "${origin}/mcp"`,
    `header = "Authorization: Bearer ${bot.token}"`,
    'header = "Content-Type: application/json"',
    'header = "Accept: application/json, text/event-stream"',
    `header = "mcp-protocol-version: ${PROTOCOL}"`,
    `header = "mcp-method: ${method}"`,
    ...(name === undefined ? [] : [`header = "mcp-name: ${name}"`]),
    `data = ${JSON.stringify(JSON.stringify(message))}`,
    'write-out = "\\n%{http_code}"',
    "show-error",
  ].join("\n");
};

/** What `curl` printed for `config`, which must exit 0. @param {string} config */
const curled = (config) => {
  try {
    const { status, stderr, stdout } = runCommand({
      arguments: ["--silent", "--config", "-"],
      command: environment("MAIA_BENCH_CURL") ?? "curl",
      cwd: process.cwd(),
      input: config,
      timeoutMilliseconds: 60_000,
    });
    expect(status === 0, `curl exited ${String(status)}: ${stderr.trim()}`);
    return stdout;
  } catch (error) {
    const { code } = /** @type {NodeJS.ErrnoException} */ (error);
    if (code === "ENOENT") unsupported("curl is not installed");
    throw error;
  }
};

/**
 * One MCP message to the Node's endpoint as `bot`: its answer, when the
 * body holds one, and the HTTP status. @param {Bot} bot @param {Call} call
 * @returns {Reply}
 */
const mcp = (bot, call) => {
  const printed = curled(curlConfig(bot, call));
  const cut = printed.lastIndexOf("\n");
  const text = printed.slice(0, cut).trim();
  const http = Number(printed.slice(cut + 1));
  return text === ""
    ? { http }
    : { answer: /** @type {Answer} */ (JSON.parse(text)), http };
};

/** The tools `bot` lists, which must answer. @param {Bot} bot @returns {ReadonlyArray<Tool>} */
const toolsOf = (bot) => {
  const { answer, http } = mcp(bot, { method: "tools/list" });
  const tools = answer?.result?.tools;
  expect(
    http === 200 && tools !== undefined,
    `${bot.name} could not list its tools: HTTP ${String(http)}`,
  );
  return tools;
};

/**
 * `bot` calls tool `name` with `input`.
 * @param {Bot} bot @param {string} name @param {object} input
 */
const called = (bot, name, input) =>
  mcp(bot, {
    method: "tools/call",
    name,
    parameters: { arguments: input, name },
  });

/** The JSON a tool answered, which must not be an error. @param {Reply} sent @param {string} what @returns {Readonly<Record<string, unknown>>} */
const toolResult = ({ answer, http }, what) => {
  const text = answer?.result?.content?.[0]?.text;
  expect(
    http === 200 && answer?.result?.isError !== true && text !== undefined,
    `${what} did not answer: HTTP ${String(http)}, ${answer?.error?.message ?? text ?? "no content"}`,
  );
  /** @type {Readonly<Record<string, unknown>>} */
  const parsed = JSON.parse(text);
  return parsed;
};

/** The IDs of listed Projects. @param {ReadonlyArray<{ id: string }>} items */
const projectIds = (items) => items.map(({ id }) => id).join(",");

/**
 * The reader lists no tool that changes something, the operator lists
 * `CHANGE`, and the reader's `project_list` answers the Projects the CLI
 * lists. @param {Bot} reader @param {Bot} operator
 */
const readerReads = (reader, operator) => {
  const tools = toolsOf(reader);
  const changing = tools.filter(
    ({ annotations }) => annotations?.readOnlyHint !== true,
  );
  expect(
    tools.some(({ name }) => name === "project_list") && changing.length === 0,
    `the reader lists ${String(tools.length)} tools, ${changing.map(({ name }) => name).join(", ") || "none"} of them changing something`,
  );
  expect(
    !tools.some(({ name }) => name === CHANGE),
    `the reader lists ${CHANGE}`,
  );
  expect(
    toolsOf(operator).some(({ name }) => name === CHANGE),
    `the operator does not list ${CHANGE}`,
  );
  const listed = toolResult(
    called(reader, "project_list", { limit: 10 }),
    "the reader's project_list",
  );
  /** @type {{ items: ReadonlyArray<{ id: string }> }} */
  const shown = reply(["project", "list", "--limit", "10"]);
  const items = /** @type {ReadonlyArray<{ id: string }>} */ (
    listed.items ?? []
  );
  expect(
    items.length > 0 && projectIds(items) === projectIds(shown.items),
    `the reader's project_list answers [${projectIds(items)}], not the CLI's [${projectIds(shown.items)}]`,
  );
};

/**
 * The reader's call to `CHANGE` fails as a tool outside its list, and the
 * operator's identical call answers a confirmation request for the person.
 * @param {Bot} reader @param {Bot} operator
 * @returns {string} the inbox item of the operator's proposal
 */
const roleDecides = (reader, operator) => {
  const input = { commandId: "team-roles-pause" };
  const { answer, http } = called(reader, CHANGE, input);
  const error = answer?.error;
  expect(
    http === 200 &&
      answer?.result === undefined &&
      error?.code === NOT_LISTED.code &&
      error.message === NOT_LISTED.message,
    `the reader's ${CHANGE} was not refused as a tool outside its list (${String(NOT_LISTED.code)}): HTTP ${String(http)}, ${error === undefined ? "no error" : `${String(error.code)} ${error.message}`}`,
  );
  const proposal = toolResult(
    called(operator, CHANGE, input),
    `the operator's ${CHANGE}`,
  );
  const confirmation = /** @type {{ by?: string; itemId?: string }} */ (
    proposal.confirmation ?? {}
  );
  expect(
    proposal.status === "confirmation_required" &&
      proposal.operation === "node.update.pause" &&
      proposal.principalId === operator.id &&
      confirmation.by === "person" &&
      typeof confirmation.itemId === "string",
    `the operator's ${CHANGE} answered ${String(proposal.status)} for ${String(proposal.principalId)}, not a confirmation request for a person`,
  );
  return confirmation.itemId;
};

/**
 * The person's inbox holds the operator's proposal, and no other item.
 * @param {string} itemId @param {Bot} operator
 */
const proposalWaits = (itemId, operator) => {
  /** @type {{ items: ReadonlyArray<{ botName?: string; itemId: string; kind: string }> }} */
  const { items } = reply(["inbox", "list"]);
  expect(
    items.length === 1 &&
      items[0]?.itemId === itemId &&
      items[0].kind === "confirmation" &&
      items[0].botName === OPERATOR,
    `the inbox holds ${String(items.length)} items, not the operator's one proposal`,
  );
  /** @type {{ confirmation: { operation: string; principalId: string; status: string } }} */
  const { confirmation } = reply(["inbox", "show", itemId]);
  expect(
    confirmation.principalId === operator.id &&
      confirmation.operation === "node.update.pause" &&
      confirmation.status === "pending",
    `the proposal in the inbox names ${confirmation.operation} by ${confirmation.principalId}, ${confirmation.status}`,
  );
};

/**
 * The person previews and confirms the reader's revocation, which adds one
 * receipt and leaves the operator active. @param {Bot} reader @param {string} actor
 */
const revocation = (reader, actor) => {
  const before = seen();
  /** @type {Preview} */
  const { change, commandId, ...preview } = reply([
    "principal",
    "revoke",
    reader.id,
    "--dry-run",
  ]);
  expect(
    change.kind === "revoke" && change.principalId === reader.id,
    `the revocation preview names a ${change.kind} of ${String(change.principalId)}`,
  );
  unchanged(before, "after the revocation preview");
  const done = confirmed("revoke", { ...preview, change, commandId });
  expect(
    done.principalId === reader.id &&
      done.state === "revoked" &&
      done.token === undefined,
    `the revocation left ${done.principalId} ${done.state}`,
  );
  oneReceipt(before, { actor, commandId, done });
  const states = principalsLine();
  expect(
    states === `${OPERATOR} operator active, ${READER} reader revoked`,
    `after the revocation, the bots are [${states}]`,
  );
};

/**
 * The revoked reader's token fails with 401 and `authentication_failed`,
 * and the operator's still lists its tools. @param {Bot} reader @param {Bot} operator
 */
const tokenRevoked = (reader, operator) => {
  const { answer, http } = mcp(reader, { method: "tools/list" });
  const code = answer?.payload?.error?.code;
  expect(
    http === 401 &&
      code === "authentication_failed" &&
      answer?.result === undefined,
    `the revoked reader's token answered HTTP ${String(http)} ${code ?? ""}, not 401 authentication_failed`,
  );
  expect(
    toolsOf(operator).some(({ name }) => name === CHANGE),
    "after the revocation, the operator lost its tools",
  );
};

verify(import.meta.url, () => {
  const actor = person();
  expect(principalsLine() === "", "the Node holds a bot before the story");
  const reader = added(READER, "reader", actor);
  const operator = added(OPERATOR, "operator", actor);
  const before = seen();
  readerReads(reader, operator);
  const itemId = roleDecides(reader, operator);
  unchanged(before, "after the bots' calls");
  proposalWaits(itemId, operator);
  revocation(reader, actor);
  tokenRevoked(reader, operator);
});
