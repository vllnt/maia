/**
 * TEST INFRASTRUCTURE. The source of a stand-in for the Codex app-server: the
 * JSON lines the Node exchanges with it to start a Session, run a turn and
 * read the thread back. It answers the handshake, opens a thread, ends each
 * turn with one line that repeats the turn's words, and keeps each thread's
 * items in a file beside itself, because the Node reads a transcript through
 * a new process.
 */
export const CODEX_DRIVER_SOURCE = `
const { randomUUID } = require("node:crypto");
const { existsSync, readFileSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");
const send = (value) => process.stdout.write(JSON.stringify(value) + "\\n");
const fileOf = (threadId) => join(__dirname, "thread-" + threadId.replaceAll(/[^a-z0-9_]/gu, "") + ".json");
const itemsOf = (threadId) => existsSync(fileOf(threadId)) ? JSON.parse(readFileSync(fileOf(threadId), "utf8")) : [];
const wordsOf = (params) => (params.input ?? []).map((part) => part.text ?? "").join(" ").trim();
const open = (threadId) => ({ sandbox: { type: "readOnly" }, thread: { id: threadId } });
const answers = {
  "account/rateLimits/read": () => ({ rateLimits: { primary: null, secondary: null } }),
  "account/read": () => ({ account: { planType: "pro", type: "chatgpt" }, requiresOpenaiAuth: true }),
  initialize: () => ({ codexHome: "/private/codex", platformFamily: "unix", platformOs: "linux", userAgent: "maia_node/0.153.4 (test)" }),
  "mcpServerStatus/list": () => ({ data: [], nextCursor: null }),
  "thread/read": ({ includeTurns, threadId }) => ({ thread: { historyMode: "legacy", id: threadId, ...(includeTurns ? { turns: [{ id: "turn_web", items: itemsOf(threadId) }] } : {}) } }),
  "thread/resume": ({ threadId }) => open(threadId),
  "thread/start": () => open("thread_" + randomUUID().replaceAll("-", "")),
  "turn/interrupt": () => ({}),
  "turn/start": () => ({ turn: { id: "turn_web", status: "inProgress" } }),
};
const run = ({ threadId, ...params }) => {
  const reply = { id: "item_" + randomUUID().replaceAll("-", ""), text: "Heard: " + wordsOf(params), type: "agentMessage" };
  const asked = { content: [{ text: wordsOf(params), type: "text" }], id: "item_" + randomUUID().replaceAll("-", ""), type: "userMessage" };
  writeFileSync(fileOf(threadId), JSON.stringify([...itemsOf(threadId), asked, reply]));
  send({ method: "item/completed", params: { item: reply, threadId } });
  send({ method: "turn/completed", params: { threadId, turn: { id: "turn_web", status: "completed" } } });
};
const take = (message) => {
  const answer = answers[message.method];
  if (answer === undefined || message.id === undefined) return;
  send({ id: message.id, result: answer(message.params ?? {}) });
  if (message.method === "turn/start") run(message.params);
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
