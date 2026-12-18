/**
 * The Codex version the stand-in reports; every test Node that runs it
 * expects this version.
 */
export const CODEX_DRIVER_VERSION = "0.153.4";

const CODEX_DRIVER_DEFAULT_MODEL = "gpt-stand-in-large";

/** The visible models the stand-in lists. */
export const CODEX_DRIVER_MODELS = [
  CODEX_DRIVER_DEFAULT_MODEL,
  "gpt-stand-in-small",
  "gpt-stand-in-fixed",
];

/** The names it gives them, which the picker shows in place of the ids. */
export const CODEX_DRIVER_MODEL_NAMES = [
  "Stand-in large",
  "Stand-in small",
  "Stand-in fixed",
];

const CODEX_DRIVER_MODEL_ENTRIES = [
  {
    defaultReasoningEffort: "medium",
    displayName: "Stand-in large",
    hidden: false,
    id: "large",
    isDefault: true,
    model: CODEX_DRIVER_DEFAULT_MODEL,
    supportedReasoningEfforts: [
      { description: "Light", reasoningEffort: "low" },
      { description: "Balanced", reasoningEffort: "medium" },
      { description: "Deep", reasoningEffort: "high" },
      { description: "Deeper", reasoningEffort: "xhigh" },
      { description: "Deepest", reasoningEffort: "max" },
      { description: "Unbounded", reasoningEffort: "ultra" },
    ],
  },
  {
    defaultReasoningEffort: "low",
    displayName: "Stand-in small",
    hidden: false,
    id: "small",
    isDefault: false,
    model: "gpt-stand-in-small",
    supportedReasoningEfforts: [
      { description: "Light", reasoningEffort: "low" },
      { description: "Balanced", reasoningEffort: "medium" },
    ],
  },
  {
    displayName: "Stand-in fixed",
    hidden: false,
    id: "fixed",
    isDefault: false,
    model: "gpt-stand-in-fixed",
    supportedReasoningEfforts: [],
  },
  {
    displayName: "Stand-in hidden",
    hidden: true,
    id: "hidden",
    isDefault: false,
    model: "gpt-stand-in-hidden",
  },
];

/**
 * TEST INFRASTRUCTURE. The source of a stand-in for the Codex app-server: the
 * JSON lines the Node exchanges with it to start a Session, run a turn and
 * read the thread back. It keeps each thread's items, the turn that made
 * each one and the token total in a file beside itself, because the Node
 * reads a transcript through a new process. That read can come while a turn
 * still writes, so each save writes a whole file and renames it in place: a
 * read that met a half-written file ended the reader with exit 1, which the
 * Node answers as a 500 (CI run 47577864294). `thread/read` groups the items
 * under their turns, as Codex does. A method it does not know gets a JSON-RPC "method not found"
 * error, never silence, so no Node request waits on it.
 *
 * Each turn reports one model call's token usage and, unless it asks or
 * fails, one command it ran, then a reply that repeats the turn's words
 * ("Heard: <words>"). The words choose the turn's course:
 *
 * - `Ask: <question>` asks a person `<question>` with the options Yes and
 *   No, and replies with the answer once the person answers.
 * - `Ask twice: <words>` asks two questions at once, each with two options
 *   and their descriptions, and replies with each question's answers once
 *   the person answers.
 * - `Fail: <words>` ends the turn as failed.
 * - `Wait: <words>` keeps its command running for 20 seconds before it
 *   ends, so a page can show a Session at work.
 * - `Hold: <words>` keeps the turn running until a steer ends it, which
 *   it answers "Steered: <steer's words>", or an interrupt. A goal context
 *   update joins the held turn and leaves it running.
 * - `Call: <tool> <JSON arguments>` calls one of Maia's worker tools, as
 *   a model would: through the `maia_worker` MCP server the Node names in
 *   the stand-in's `-c` overrides, with the Session's own credential. It
 *   replies "Called <tool>: <the tool's text>", the text starting with
 *   "error: " when the tool refused.
 * - `Fill: <n>` grows the thread to `<n>` items in all, counting the turn's
 *   own message, command and reply: a long transcript of mixed items
 *   (person and agent text, commands with output, diffs, images, web
 *   searches and MCP calls), for the list benchmark (`e2e/bench`). It
 *   writes the thread once and streams none of them: the benchmark reads
 *   the transcript back, and 3,000 notifications at once ended with the
 *   Node fencing the stand-in on macOS (cleanup unknown, 4 Dec). The
 *   stand-in pages a filled thread as Codex pages a current one, through
 *   `thread/turns/list`, two items a turn: one record of a whole long
 *   thread (over 256 KiB) ends the Node's read process today.
 * - `Edit: <JSON plan>` carries out a scripted change, as a coding agent
 *   would: the plan names a file (`path`, inside the Session's folder), its
 *   new `content`, and a `check` command as an argument list. It writes the
 *   file in the folder the Node opened the thread in, runs the check there,
 *   and reports a file change, then the command with its real exit code and
 *   output, then "Edited <path>; <check> exited <code>". A plan it cannot
 *   read gets "Edited: error: ..." and changes nothing.
 *
 * A turn whose input carries images keeps them on its user message, as
 * Codex does, and its reply names their media types after the words
 * ("Heard: <words> [images: image/png]"), so a test sees what reached it.
 * Each text input stays a text part of its own on the user message, as
 * Codex keeps it; the words are the first, and a later one that opens with
 * Maia's attachment header names its file in the reply
 * ("Heard: <words> [files: chart.html]").
 *
 * `--version` prints `codex-cli <CODEX_DRIVER_VERSION>` and exits, as Codex
 * does: a Node runs it before it plans the stand-in's approval, and refuses
 * one that prints no version.
 *
 * It lists three models and a hidden one (`model/list`, {@link
 * CODEX_DRIVER_MODELS}). Opening a thread reports its effective model,
 * including the account default. When launched with a model (`-c model="<id>"`),
 * its replies end with that model ("Heard: <words> [model: <id>]"), so a test
 * sees which model reached the CLI. A `turn/start` that names a `model`
 * replaces it for that turn and the thread's later ones, as Codex keeps it.
 * A model named `unserved-…` fails every turn as Codex 0.170 refuses a
 * model no provider of its configuration serves (`modelNotFound`, "unknown
 * provider for model <id>").
 */
export const CODEX_DRIVER_SOURCE = `
if (process.argv[2] === "--version") {
  process.stdout.write("codex-cli ${CODEX_DRIVER_VERSION}\\n");
  process.exit(0);
}
const { spawnSync } = require("node:child_process");
const { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } = require("node:fs");
const { dirname, isAbsolute, join, relative, resolve } = require("node:path");
const send = (value) => process.stdout.write(JSON.stringify(value) + "\\n");
const fileOf = (threadId) => join(__dirname, "thread-" + threadId.replaceAll(/[^a-z0-9_]/gu, "") + ".json");
const stateOf = (threadId) => existsSync(fileOf(threadId)) ? JSON.parse(readFileSync(fileOf(threadId), "utf8")) : { items: [], total: 0, turnOf: [] };
/** Adds items made by the turn \`turnId\`, so a read groups each item under its turn, as Codex does. */
const added = (state, turnId, items) => ({ ...state, items: [...state.items, ...items], turnOf: [...state.turnOf, ...items.map(() => turnId)] });
/** The thread's turns in order: each run of items one turn made. */
const turnsOf = ({ items, turnOf }) => items.reduce((turns, value, index) => {
  const id = turnOf[index];
  const last = turns.at(-1);
  if (last?.id === id) last.items.push(value);
  else turns.push({ id, items: [value] });
  return turns;
}, []);
/** Writes the whole thread, then renames it in place, so a read in another process never sees half a file. */
const save = (threadId, state) => {
  const part = fileOf(threadId) + "." + String(process.pid) + ".tmp";
  writeFileSync(part, JSON.stringify(state));
  renameSync(part, fileOf(threadId));
};
const counterFile = join(__dirname, "codex-counter");
const nextId = (prefix) => {
  const next = (existsSync(counterFile) ? Number(readFileSync(counterFile, "utf8")) : 0) + 1;
  writeFileSync(counterFile, String(next));
  return prefix + "_" + String(next).padStart(4, "0");
};
const textsOf = (params) => (params.input ?? []).filter((part) => part.type === "text" && typeof part.text === "string");
const wordsOf = (params) => (textsOf(params)[0]?.text ?? "").trim();
const filesOf = (params) => textsOf(params).slice(1).map(({ text }) => /^Attached file "([^"]*)"/u.exec(text)?.[1]).filter((name) => name !== undefined);
const launchModel = process.argv.slice(2).map((argument) => /^model="(.+)"$/u.exec(argument)?.[1]).find((model) => model !== undefined);
const open = (threadId) => ({
  model: stateOf(threadId).model ?? launchModel ?? ${JSON.stringify(CODEX_DRIVER_DEFAULT_MODEL)},
  sandbox: { type: "readOnly" },
  thread: { id: threadId },
});
const breakdown = (input, output) => ({ cachedInputTokens: Math.floor(input / 4), inputTokens: input, outputTokens: output, reasoningOutputTokens: Math.floor(output / 2), totalTokens: input + output });
/** Items per turn of a filled thread as \`thread/turns/list\` pages it: one exchange each, so a page of 100 turns stays near 120 KB. */
const TURN_ITEMS = 2;
let limitReset = 0;
const answers = {
  "account/rateLimits/read": () => ({ rateLimits: { primary: Date.now() < limitReset * 1000 ? { usedPercent: 100, resetsAt: limitReset } : null, secondary: null } }),
  "account/read": () => ({ account: { planType: "pro", type: "chatgpt" }, requiresOpenaiAuth: true }),
  "config/read": () => ({ config: {}, origins: {} }),
  initialize: () => ({ codexHome: "/private/codex", platformFamily: "unix", platformOs: "linux", userAgent: "maia_node/${CODEX_DRIVER_VERSION} (test)" }),
  "model/list": () => ({ data: ${JSON.stringify(CODEX_DRIVER_MODEL_ENTRIES)}, nextCursor: null }),
  "thread/list": () => ({ data: [], nextCursor: null }),
  "thread/read": ({ includeTurns, threadId }) => ({ thread: { historyMode: stateOf(threadId).paged ? "paginated" : "legacy", id: threadId, ...(includeTurns ? { turns: turnsOf(stateOf(threadId)) } : {}) } }),
  "thread/turns/list": ({ cursor, limit, threadId }) => {
    const items = stateOf(threadId).items;
    const turns = Array.from({ length: Math.ceil(items.length / TURN_ITEMS) }, (_, index) => ({ id: "turn_page_" + String(index), items: items.slice(index * TURN_ITEMS, (index + 1) * TURN_ITEMS) }));
    const from = Number(cursor ?? "0");
    const next = from + limit;
    return { data: turns.slice(from, next), nextCursor: next < turns.length ? String(next) : null };
  },
  "thread/resume": ({ threadId }) => open(threadId),
  "thread/start": () => open(nextId("thread")),
  "turn/interrupt": () => ({}),
};
const TWO_QUESTIONS = [
  { header: "Store", id: "store", options: [{ description: "A server the team runs.", label: "Postgres" }, { description: "One file beside the app.", label: "SQLite" }], question: "Which store should the release use?" },
  { header: "Checks", id: "checks", options: [{ description: "Static rules only.", label: "Lint" }, { description: "Unit and end-to-end suites.", label: "Tests" }], question: "Which checks must pass first?" },
];
/** Questions waiting on a person, by the request id the stand-in sent. */
const asked = new Map();
/** Held turns, by turn id: the thread each runs on. */
const held = new Map();
/** The worker MCP server's override, as the Node passes it after a "-c". */
const workerConfig = process.argv.find((argument) => argument.startsWith("mcp_servers.maia_worker="));
/** Starts the worker server once and returns its tool call, or nothing when the Node named none. */
const startWorker = () => {
  if (workerConfig === undefined) return undefined;
  const command = JSON.parse(/command=("(?:[^"\\\\]|\\\\.)*")/u.exec(workerConfig)[1]);
  const args = JSON.parse(/,args=(\\[.*?\\]),enabled=/u.exec(workerConfig)[1]);
  const server = require("node:child_process").spawn(command, args, { stdio: ["pipe", "pipe", "ignore"] });
  const pending = new Map();
  let rest = "";
  let last = 0;
  server.stdout.setEncoding("utf8");
  server.stdout.on("data", (chunk) => {
    rest += chunk;
    const lines = rest.split("\\n");
    rest = lines.pop() ?? "";
    for (const line of lines) {
      if (line.trim() === "") continue;
      const message = JSON.parse(line);
      pending.get(message.id)?.(message);
      pending.delete(message.id);
    }
  });
  server.on("exit", () => {
    for (const settle of pending.values()) settle({ error: { message: "The worker server exited." } });
    pending.clear();
  });
  const request = (method, params) => new Promise((settle) => {
    last += 1;
    pending.set(last, settle);
    server.stdin.write(JSON.stringify({ id: last, jsonrpc: "2.0", method, params }) + "\\n");
  });
  const ready = request("initialize", { capabilities: {}, clientInfo: { name: "codex-stand-in", version: "0.0.0" }, protocolVersion: "2025-06-18" })
    .then(() => server.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\\n"));
  return (name, input) => ready.then(() => request("tools/call", { arguments: input, name }));
};
let worker;
const callTool = (name, input) => {
  worker ??= startWorker();
  return worker === undefined ? Promise.resolve({ error: { message: "The Node named no worker server." } }) : worker(name, input);
};
const outcomeOf = (message) => message.error !== undefined
  ? "error: " + message.error.message
  : (message.result?.isError ? "error: " : "") + (message.result?.content ?? []).map((part) => part.text ?? "").join("");
const usage = (threadId, turnId, words) => {
  const state = stateOf(threadId);
  const input = 1200 + words.length * 10;
  const output = 300 + words.length * 3;
  const total = state.total + input + output;
  save(threadId, { ...state, total });
  const before = state.total;
  send({ method: "thread/tokenUsage/updated", params: { threadId, tokenUsage: { last: breakdown(input, output), modelContextWindow: 200000, total: breakdown(Math.round(before * 0.8) + input, total - Math.round(before * 0.8) - input) }, turnId } });
};
const item = (threadId, turnId, value) => {
  save(threadId, added(stateOf(threadId), turnId, [value]));
  send({ method: "item/completed", params: { item: value, threadId, turnId } });
};
const reply = (threadId, turnId, text) => {
  item(threadId, turnId, { id: nextId("item"), text, type: "agentMessage" });
  send({ method: "turn/completed", params: { threadId, turn: { id: turnId, status: "completed" } } });
};
const PIXEL = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const lines = (count, line) => Array.from({ length: count }, (_, index) => line(index)).join("\\n");
const fillItem = (index) => {
  const id = "item_fill_" + String(index).padStart(5, "0");
  const label = "Item " + String(index);
  switch (index % 10) {
    case 0: return { content: [{ text: label + ": check the next part of the release notes and say what changed.", type: "text" }], id, type: "userMessage" };
    case 1:
    case 2: return { id, text: label + ": here is what I found.\\n\\n" + lines(4, (line) => "- Point " + String(line + 1) + " of the review, with enough words to wrap a line in a narrow chat column.") + "\\n\\n\`\`\`ts\\n" + lines(6, (line) => "const value" + String(line) + " = compute(" + String(line) + ");") + "\\n\`\`\`", type: "agentMessage" };
    case 3:
    case 4: return { aggregatedOutput: lines(40, (line) => "src/module-" + String(line) + ".ts: ok (" + String(line * 7) + " ms)"), command: "pnpm test --filter part-" + String(index), exitCode: 0, id, status: "completed", type: "commandExecution" };
    case 5: return { changes: [{ diff: lines(40, (line) => (line % 2 === 0 ? "-" : "+") + "  return part" + String(line) + "(input);"), kind: { type: "update" }, path: "src/part-" + String(index) + ".ts" }], id, status: "completed", type: "fileChange" };
    case 6: return { id, text: label + ": done.", type: "agentMessage" };
    case 7: return { content: [{ text: label + ": does this screenshot look right?", type: "text" }, { type: "image", url: PIXEL }], id, type: "userMessage" };
    case 8: return { action: { query: "release notes " + String(index), type: "search" }, id, query: "release notes " + String(index), type: "webSearch" };
    default: return { arguments: { path: "docs/" + String(index) + ".md" }, id, result: { content: [{ text: "ok", type: "text" }] }, server: "docs", status: "completed", tool: "read", type: "mcpToolCall" };
  }
};
const fill = (threadId, turnId, words) => {
  const count = Math.max(0, Number.parseInt(words.slice(5).trim(), 10) - 3);
  const items = Array.from({ length: count }, (_, index) => fillItem(index));
  save(threadId, { ...added(stateOf(threadId), turnId, items), paged: true });
};
const imagesOf = (params) => (params.input ?? []).filter((part) => part.type === "image" && typeof part.url === "string");
const modelNoteOf = (model) => model === undefined ? "" : " [model: " + model + "]";
const heardOf = (words, images, files = [], model = launchModel) => (images.length === 0 ? "Heard: " + words : "Heard: " + words + " [images: " + images.map((part) => part.url.slice(5, part.url.indexOf(";"))).join(", ") + "]") + (files.length === 0 ? "" : " [files: " + files.join(", ") + "]") + modelNoteOf(model);
/** An \`Edit:\` turn's plan when it names a file inside \`folder\`, its content and a check; otherwise nothing. */
const planOf = (json, folder) => {
  let plan;
  try {
    plan = JSON.parse(json);
  } catch {
    return undefined;
  }
  if (typeof plan?.path !== "string" || typeof plan.content !== "string" || !Array.isArray(plan.check)) return undefined;
  if (plan.check.length === 0 || !plan.check.every((part) => typeof part === "string")) return undefined;
  const target = resolve(folder, plan.path);
  const inside = relative(folder, target);
  return inside === "" || inside === ".." || inside.startsWith("../") || isAbsolute(inside) ? undefined : { ...plan, target };
};
const diffLines = (text, sign) => text.split("\\n").filter((line) => line !== "").map((line) => sign + line);
/** Writes the plan's file in the thread's folder, runs its check there, and reports both as Codex does. */
const edit = (threadId, turnId, json) => {
  const folder = stateOf(threadId).cwd ?? process.cwd();
  const plan = planOf(json, folder);
  if (plan === undefined) {
    reply(threadId, turnId, "Edited: error: the plan needs a path inside the Session's folder, its content and a check command.");
    return;
  }
  const existed = existsSync(plan.target);
  const before = existed ? readFileSync(plan.target, "utf8") : "";
  mkdirSync(dirname(plan.target), { recursive: true });
  writeFileSync(plan.target, plan.content);
  const diff = [...diffLines(before, "-"), ...diffLines(plan.content, "+")].join("\\n");
  item(threadId, turnId, { changes: [{ diff, kind: { type: existed ? "update" : "add" }, path: plan.path }], id: nextId("item"), status: "completed", type: "fileChange" });
  const [program, ...args] = plan.check;
  const ran = spawnSync(program, args, { cwd: folder, encoding: "utf8" });
  const exitCode = typeof ran.status === "number" ? ran.status : 127;
  const output = (ran.stdout ?? "") + (ran.stderr ?? "") + (ran.error === undefined ? "" : ran.error.message + "\\n");
  const command = plan.check.join(" ");
  item(threadId, turnId, { aggregatedOutput: output, command, exitCode, id: nextId("item"), status: exitCode === 0 ? "completed" : "failed", type: "commandExecution" });
  reply(threadId, turnId, "Edited " + plan.path + "; " + command + " exited " + String(exitCode));
};
const run = (turnId, { threadId, ...params }) => {
  const words = wordsOf(params);
  const images = imagesOf(params);
  const texts = textsOf(params).map(({ text }, index) => ({ text: index === 0 ? words : text, type: "text" }));
  save(threadId, added(stateOf(threadId), turnId, [{ content: [...(texts.length === 0 ? [{ text: words, type: "text" }] : texts), ...images.map(({ url }) => ({ type: "image", url }))], id: nextId("item"), type: "userMessage" }]));
  usage(threadId, turnId, words);
  if (typeof params.model === "string") save(threadId, { ...stateOf(threadId), model: params.model });
  const model = stateOf(threadId).model ?? launchModel;
  if (words.startsWith("Limit:") && (limitReset === 0 || Date.now() < limitReset * 1000)) {
    if (limitReset === 0) limitReset = Math.floor(Date.now() / 1000) + 30;
    const error = { codexErrorInfo: "usageLimitExceeded" };
    send({ method: "turn/completed", params: { threadId, turn: { error, id: turnId, status: "failed" } } });
    return;
  }
  if (model?.startsWith("unserved-")) {
    const refusal = { codexErrorInfo: "modelNotFound", message: "unknown provider for model " + model };
    send({ method: "error", params: { error: refusal, threadId, turnId, willRetry: false } });
    send({ method: "turn/completed", params: { threadId, turn: { error: refusal, id: turnId, status: "failed" } } });
    return;
  }
  if (words.startsWith("Fail:")) {
    send({ method: "error", params: { error: { message: "The stand-in failed the turn." }, threadId, turnId, willRetry: false } });
    send({ method: "turn/completed", params: { threadId, turn: { error: { message: "The stand-in failed the turn." }, id: turnId, status: "failed" } } });
    return;
  }
  if (words.startsWith("Call:")) {
    const [, name = "", json = ""] = /^Call:\\s*(\\S*)\\s*(.*)$/su.exec(words) ?? [];
    let input;
    try {
      input = json === "" ? {} : JSON.parse(json);
    } catch {
      reply(threadId, turnId, "Called " + name + ": error: the arguments are not JSON.");
      return;
    }
    callTool(name, input).then((message) => reply(threadId, turnId, "Called " + name + ": " + outcomeOf(message)));
    return;
  }
  if (words.startsWith("Edit:")) {
    edit(threadId, turnId, words.slice(5).trim());
    return;
  }
  if (words.startsWith("Hold:")) {
    held.set(turnId, threadId);
    return;
  }
  if (words.startsWith("Ask twice:")) {
    const id = nextId("ask");
    asked.set(id, { threadId, turnId });
    send({ id, method: "item/tool/requestUserInput", params: { itemId: nextId("item"), questions: TWO_QUESTIONS, threadId, turnId } });
    return;
  }
  if (words.startsWith("Ask:")) {
    const id = nextId("ask");
    asked.set(id, { threadId, turnId });
    send({ id, method: "item/tool/requestUserInput", params: { itemId: nextId("item"), questions: [{ header: "Question", id: "question_1", options: [{ label: "Yes" }, { label: "No" }], question: words.slice(4).trim() }], threadId, turnId } });
    return;
  }
  const command = { aggregatedOutput: "On branch main\\nnothing to commit, working tree clean\\n", command: "git status", exitCode: 0, id: nextId("item"), status: "completed", type: "commandExecution" };
  send({ method: "item/started", params: { item: { ...command, aggregatedOutput: null, exitCode: null, status: "inProgress" }, threadId, turnId } });
  const finish = () => {
    item(threadId, turnId, command);
    reply(threadId, turnId, heardOf(words, images, filesOf(params), model));
  };
  if (words.startsWith("Fill:")) fill(threadId, turnId, words);
  if (words.startsWith("Wait:")) setTimeout(finish, 20000);
  else finish();
};
/** Keeps the folder the Node opened a thread in, where an \`Edit:\` turn works. */
const keepFolder = (threadId, cwd) => {
  if (typeof threadId === "string" && typeof cwd === "string") save(threadId, { ...stateOf(threadId), cwd });
};
const answerOf = (result) => {
  const answers = Object.values(result?.answers ?? {}).map((answer) => (answer?.answers ?? []).join(" + "));
  return answers.length === 0 ? "no answer" : answers.join(" | ");
};
const take = (message) => {
  if (message.method === undefined && asked.has(message.id)) {
    const { threadId, turnId } = asked.get(message.id);
    asked.delete(message.id);
    reply(threadId, turnId, "Answered: " + answerOf(message.result));
    return;
  }
  if (message.id === undefined || message.method === undefined) return;
  const heldTurn = message.params?.expectedTurnId ?? message.params?.turnId;
  if ((message.method === "turn/steer" || message.method === "turn/interrupt") && held.has(heldTurn)) {
    const threadId = held.get(heldTurn);
    if (message.method === "turn/interrupt") {
      held.delete(heldTurn);
      send({ id: message.id, result: {} });
      send({ method: "turn/completed", params: { threadId, turn: { id: heldTurn, status: "interrupted" } } });
      return;
    }
    const words = wordsOf(message.params);
    send({ id: message.id, result: { turnId: heldTurn } });
    item(threadId, heldTurn, { content: [{ text: words, type: "text" }], id: nextId("item"), type: "userMessage" });
    if (words.startsWith("<maia-goal ")) return;
    held.delete(heldTurn);
    reply(threadId, heldTurn, "Steered: " + words);
    return;
  }
  if (message.method === "turn/steer") {
    send({ error: { code: -32600, message: "No running turn to steer." }, id: message.id });
    return;
  }
  if (message.method === "turn/start") {
    const turnId = nextId("turn");
    send({ id: message.id, result: { turn: { id: turnId, status: "inProgress" } } });
    run(turnId, message.params ?? {});
    return;
  }
  if (Object.hasOwn(answers, message.method)) {
    const result = answers[message.method](message.params ?? {});
    keepFolder(result?.thread?.id, message.params?.cwd);
    send({ id: message.id, result });
  } else send({ error: { code: -32601, message: "Method not found: " + message.method }, id: message.id });
};
let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  const lines = buffer.split("\\n");
  buffer = lines.pop() ?? "";
  for (const line of lines) if (line.trim() !== "") take(JSON.parse(line));
});
`;
