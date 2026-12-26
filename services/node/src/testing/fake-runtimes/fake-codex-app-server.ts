/** The text that keeps a `deaf-interrupt` turn running past every interrupt. */
export const FAKE_CODEX_HANG_MARKER = "FAKE-CODEX-HANG";

/**
 * A module that emulates the subset of `codex app-server` Maia drives. Run it
 * with Node as `driver.mjs <log> <mode>`: it logs each request to `<log>`,
 * its launch to `<log>.launch` and every launch to `<log>.launches`; `mode`
 * selects a scenario such as `mcp-worker`, `long-history`, which answers a
 * thread request with more than 512 KiB of earlier turns, `mcp-large`, whose
 * one MCP server has a tool catalog of more than 1 MiB, or `background`,
 * which reports a command's end after its turn ended, as Codex does for a
 * command its model left running. In `deaf-interrupt`, a turn whose input
 * names {@link FAKE_CODEX_HANG_MARKER} never ends, whatever Maia asks.
 * `--version` prints the version it reports at `initialize` (0.147.0 in
 * `old`, else 0.153.4) and exits before it logs a launch, as a Node runs it
 * before it plans the fake's approval.
 */
export const FAKE_CODEX_APP_SERVER_SOURCE = `
import { appendFileSync, writeFileSync } from "node:fs";
const [log, mode, ...argv] = process.argv.slice(2);
const version = mode === "old" ? "0.147.0" : "0.153.4";
if (argv[0] === "--version") {
  process.stdout.write("codex-cli " + version + "\\n");
  process.exit(0);
}
writeFileSync(log + ".launch", JSON.stringify({ argv, cwd: process.cwd(), env: { CODEX_HOME: process.env.CODEX_HOME ?? null, TMPDIR: process.env.TMPDIR ?? null, ...(process.env.MAIA_PORTS === undefined ? {} : { MAIA_PORTS: process.env.MAIA_PORTS }), ...(process.env.PORT === undefined ? {} : { PORT: process.env.PORT }) } }));
appendFileSync(log + ".launches", JSON.stringify({ argv, env: Object.keys(process.env).sort(), credential: process.env.MAIA_SESSION_CREDENTIAL ?? null, origin: process.env.MAIA_NODE_ORIGIN ?? null, pid: process.pid }) + "\\n");
const send = (value) => process.stdout.write(JSON.stringify(value) + "\\n");
let buffer = "";
let turns = 0;
let effort = mode === "effort-reset" ? "high" : undefined;
const mcpServers = (mode) => mode === "mcp-collision" ? ["maia_worker"] : mode === "mcp-large" ? ["big"] : mode.startsWith("mcp") ? ["railway", "odd.name"] : [];
const turnId = () => mode === "stale" || mode === "effort-reset" ? "turn_" + turns : "turn_native";
const backgroundCommand = (status, exitCode) => ({ aggregatedOutput: "BACKGROUND-DONE\\n", command: "sleep 1; echo BACKGROUND-DONE", exitCode, id: "exec_background", source: "unifiedExecStartup", status, type: "commandExecution" });
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  const lines = buffer.split("\\n");
  buffer = lines.pop() ?? "";
  for (const line of lines) {
    const message = JSON.parse(line);
    appendFileSync(log, line + "\\n");
    const complete = () => {
      send({ method: "item/agentMessage/delta", params: { delta: "partial" } });
      send({ method: "item/completed", params: { item: { id: "item_1", text: mode === "effort-reset" ? "effort: " + effort : "final answer", type: "agentMessage" } } });
      send({ method: "turn/completed", params: { threadId: "thread_01", turn: { id: turnId(), status: "completed" } } });
    };
    if (message.id === "server_1") {
      if (mode === "ask-retry-again") send({ method: "error", params: { error: { codexErrorInfo: { responseStreamConnectionFailed: { httpStatusCode: null } }, message: "Reconnecting... waiting for network" }, threadId: "thread_01", turnId: "turn_native", willRetry: true } });
      else complete();
    } else if (message.method === "initialize" && mode === "exit-at-start") {
      process.exit(3);
    } else if (message.method === "initialize") {
      send({ id: message.id, result: { codexHome: "/private/codex", platformFamily: "unix", platformOs: "macos", userAgent: "maia_node/" + version + " (test)" } });
    } else if (message.method === "account/read") {
      send({ id: message.id, result: mode === "signed-out" ? { account: null, requiresOpenaiAuth: true } : { account: { type: "chatgpt", planType: "pro" }, requiresOpenaiAuth: true } });
    } else if (message.method === "mcpServerStatus/list") {
      // As Codex does: it starts each enabled server and answers with its whole tool catalog.
      const tools = mode === "mcp-large" ? Object.fromEntries(Array.from({ length: 400 }, (_, index) => ["tool_" + index, { description: "x".repeat(3000), inputSchema: { type: "object" }, name: "tool_" + index }])) : {};
      send({ id: message.id, result: { data: mcpServers(mode).map((name) => ({ name, tools })), nextCursor: null } });
    } else if (message.method === "model/list" && mode === "effort-reset") {
      const second = message.params.cursor === "page_2";
      send({ id: message.id, result: { data: second
        ? [{ id: "another-model", defaultReasoningEffort: "medium" }]
        : [{ id: "stand-in", defaultReasoningEffort: "low" }],
        nextCursor: second ? null : "page_2" } });
    } else if (message.method === "config/read") {
      send({ id: message.id, result: { config: { model: "gpt-5.5", ...(mcpServers(mode).length === 0 ? {} : { mcp_servers: Object.fromEntries(mcpServers(mode).map((name) => [name, { command: "node", enabled: true }])) }) }, origins: {} } });
    } else if (mode.startsWith("reject-thread") && (message.method === "thread/start" || message.method === "thread/resume")) {
      const text = mode === "reject-thread-sandbox"
        ? "fs sandbox helper failed:\\u001b[31m bwrap: Failed to make / slave: Operation not permitted\\n(execvp of codex failed) api_key=sk-live-abcdef0123456789 Authorization: Bearer abc.def.ghi"
        : "unexpected failure\\u0007 with sk-test-1234 and " + "x".repeat(3000);
      send({ id: message.id, error: { code: -32603, message: text, data: { secret: "sk-data-9999" } } });
    } else if (message.method === "thread/start" || message.method === "thread/resume") {
      send({ id: message.id, result: { ...(mode === "effort-reset" ? { model: "stand-in", reasoningEffort: effort } : {}), ...(message.params.approvalPolicy === undefined ? {} : { approvalPolicy: message.params.approvalPolicy }), sandbox: { type: message.params.sandbox === "danger-full-access" ? "dangerFullAccess" : { "external-thread": "externalSandbox", "future-thread": "futureSandbox", "unconfined-thread": "dangerFullAccess" }[mode] ?? "readOnly" }, thread: { id: message.params.threadId ?? "thread_01", ...(mode === "long-history" ? { turns: [{ id: "turn_old", items: [{ type: "agentMessage", text: "h".repeat(600 * 1024) }] }] } : {}) } } });
      if (mode === "mcp-worker") send({ method: "mcpServer/startupStatus/updated", params: { name: "maia_worker", status: "ready" } });
      if (mode === "mcp-leak") send({ method: "mcpServer/startupStatus/updated", params: { name: "railway", status: "starting" } });
    } else if (message.method === "turn/start" && mode === "reject-turn") {
      send({ id: message.id, error: { code: -32600, message: "turn refused with sk-turn-0000" } });
    } else if (message.method === "turn/start") {
      // The app-server only changes the effective effort on a concrete override.
      if (mode === "effort-reset" && typeof message.params.effort === "string") effort = message.params.effort;
      turns += 1;
      send({ id: message.id, result: { turn: { id: turnId(), status: "inProgress" } } });
      if (mode === "approval") send({ id: "server_1", method: "item/commandExecution/requestApproval", params: {} });
      const ids = { threadId: "thread_01", turnId: "turn_native" };
      if (mode === "ask-command") send({ id: "server_1", method: "item/commandExecution/requestApproval", params: { ...ids, command: "/bin/zsh -lc 'touch /tmp/outside'", cwd: "/work", itemId: "call_1", reason: "Writes outside the worktree.", startedAtMs: 1 } });
      if (mode === "ask-patch") send({ id: "server_1", method: "item/fileChange/requestApproval", params: { ...ids, grantRoot: "/outside", itemId: "call_patch", startedAtMs: 1 } });
      const question = { header: "Database", id: "db", options: [{ description: "", label: "Postgres" }, { description: "", label: "SQLite" }], question: "Which one?" };
      if (mode === "ask-question") send({ id: "server_1", method: "item/tool/requestUserInput", params: { ...ids, isBlocking: true, itemId: "call_q", questions: [question] } });
      if (mode === "ask-questions") send({ id: "server_1", method: "item/tool/requestUserInput", params: { ...ids, isBlocking: true, itemId: "call_q", questions: [question, { header: "Port", id: "port", isOther: true, options: [{ description: "", label: "3000" }, { description: "", label: "4000" }], question: "Which port?" }] } });
      // Codex 0.160 outside Plan mode: the blocking tool only with its feature on, else a non-blocking message.
      if (mode === "ask-question-default") {
        if (argv.includes("default_mode_request_user_input")) send({ id: "server_1", method: "item/tool/requestUserInput", params: { ...ids, isBlocking: true, itemId: "call_q", questions: [question] } });
        else {
          send({ method: "item/completed", params: { ...ids, item: { delivery: "async", id: "item_q", questions: [{ options: ["Postgres", "SQLite"], title: "Which one?" }], text: "Which one?", type: "agentMessage" } } });
          send({ method: "turn/completed", params: { threadId: "thread_01", turn: { id: turnId(), status: "completed" } } });
        }
      }
      const fail = (error, willRetry, id = turnId()) => send({ method: "error", params: { error, threadId: "thread_01", turnId: id, willRetry } });
      const refusedRetry = { codexErrorInfo: { httpConnectionFailed: { httpStatusCode: 401 } }, message: "Reconnecting... 1/5" };
      const lostRetry = { codexErrorInfo: { responseStreamConnectionFailed: { httpStatusCode: null } }, message: "Reconnecting... waiting for network" };
      if (mode === "unknown-model") {
        // Codex 0.170's words for a model no provider in its configuration serves.
        const unknown = { codexErrorInfo: "modelNotFound", message: "unknown provider for model gpt-5.5" };
        fail(unknown, false);
        send({ method: "turn/completed", params: { threadId: "thread_01", turn: { error: unknown, id: "turn_native", status: "failed" } } });
      } else if (mode === "network-failure") {
        fail(lostRetry, false);
        send({ method: "turn/completed", params: { threadId: "thread_01", turn: { error: lostRetry, id: "turn_native", status: "failed" } } });
      } else if (mode === "unauthorized") {
        const refused = { codexErrorInfo: "other", message: "unexpected status 401 Unauthorized: Incorrect API key provided: sk-test-1234" };
        fail(refused, false);
        send({ method: "turn/completed", params: { threadId: "thread_01", turn: { error: refused, id: "turn_native", status: "failed" } } });
      } else if (mode === "auth-retry" || mode === "deaf-auth" || mode === "dying-auth" || (mode === "stale" && turns === 1)) {
        fail(refusedRetry, true);
      } else if (mode === "stale-401-text") {
        fail({ codexErrorInfo: "other", message: "Reconnecting... request 401 of 500" }, true);
        complete();
      } else if (mode === "stale") {
        fail(refusedRetry, true, "turn_1");
        const late = { cachedInputTokens: 0, inputTokens: 90, outputTokens: 10, reasoningOutputTokens: 0, totalTokens: 100 };
        send({ method: "thread/tokenUsage/updated", params: { threadId: "thread_01", turnId: "turn_1", tokenUsage: { last: late, total: late } } });
        send({ method: "item/completed", params: { item: { id: "item_old", text: "stale answer", type: "agentMessage" }, threadId: "thread_01", turnId: "turn_1" } });
        complete();
      } else if (mode === "deaf-reconnect") {
        fail(lostRetry, true);
      } else if (mode === "retry-ask") {
        fail(lostRetry, true);
        send({ id: "server_1", method: "item/tool/requestUserInput", params: { ...ids, isBlocking: true, itemId: "call_q", questions: [question] } });
      } else if (mode === "ask-retry" || mode === "ask-retry-again") {
        send({ id: "server_1", method: "item/tool/requestUserInput", params: { ...ids, isBlocking: true, itemId: "call_q", questions: [question] } });
        fail(lostRetry, true);
      } else if (mode === "retry-progress-retry") {
        fail(lostRetry, true);
        send({ method: "item/agentMessage/delta", params: { ...ids, delta: "partial" } });
        fail({ codexErrorInfo: { responseStreamConnectionFailed: { httpStatusCode: 429 } }, message: "Reconnecting... 2/5" }, true);
      } else if (mode === "reconnect") {
        fail({ codexErrorInfo: { responseStreamConnectionFailed: { httpStatusCode: null } }, message: "Reconnecting... waiting for network" }, true);
        fail({ codexErrorInfo: { responseStreamConnectionFailed: { httpStatusCode: null } }, message: "Reconnecting... waiting for network" }, true);
      } else if (mode === "usage") {
        const tokens = (total, cached) => ({ cachedInputTokens: cached, inputTokens: total - 10, outputTokens: 10, reasoningOutputTokens: 2, totalTokens: total });
        const usage = (total, last) => send({ method: "thread/tokenUsage/updated", params: { threadId: "thread_01", turnId: "turn_native", tokenUsage: { last, total } } });
        usage(tokens(100, 40), tokens(100, 40));
        usage(tokens(100, 40), tokens(100, 40));
        usage(tokens(250, 90), tokens(150, 50));
        complete();
      } else if (mode === "stream") {
        appendFileSync(log + ".pids", process.pid + "\\n");
        let chunk = 0;
        send({ method: "item/started", params: { ...ids, item: { id: "item_stream", text: "", type: "agentMessage" } } });
        const timer = setInterval(() => {
          chunk += 1;
          send({ method: "item/agentMessage/delta", params: { ...ids, delta: "chunk " + chunk + ";", itemId: "item_stream" } });
          appendFileSync(log + ".emitted", chunk + "\\n");
          if (chunk < 80) return;
          clearInterval(timer);
          send({ method: "item/completed", params: { ...ids, item: { id: "item_stream", text: "streamed " + chunk + " chunks", type: "agentMessage" } } });
          send({ method: "turn/completed", params: { threadId: "thread_01", turn: { id: turnId(), status: "completed" } } });
        }, 50);
      } else if (mode === "limit") {
        send({ method: "error", params: { error: { codexErrorInfo: "usageLimitExceeded", message: "limit" }, threadId: "thread_01", turnId: "turn_native", willRetry: false } });
        send({ method: "turn/completed", params: { threadId: "thread_01", turn: { id: "turn_native", status: "failed" } } });
      } else if (mode === "limit-then-network") {
        fail({ codexErrorInfo: "usageLimitExceeded", message: "limit" }, false);
        fail(lostRetry, false);
        send({ method: "turn/completed", params: { threadId: "thread_01", turn: { id: turnId(), status: "failed" } } });
      } else if (mode === "terminal-limit") {
        send({ method: "turn/completed", params: { threadId: "thread_01", turn: { error: { codexErrorInfo: "usageLimitExceeded" }, id: "turn_native", status: "failed" } } });
      } else if (mode === "background") {
        send({ method: "item/started", params: { item: backgroundCommand("inProgress", null), threadId: "thread_01", turnId: "turn_native" } });
        complete();
        setTimeout(() => send({ method: "item/completed", params: { item: backgroundCommand("completed", 0), threadId: "thread_01", turnId: "turn_native" } }), 50);
      } else if (mode === "background-interrupt") {
        send({ method: "item/started", params: { item: backgroundCommand("inProgress", null), threadId: "thread_01", turnId: "turn_native" } });
      } else if (mode !== "interrupt" && !(mode === "deaf-interrupt" && JSON.stringify(message.params.input).includes(${JSON.stringify(FAKE_CODEX_HANG_MARKER)})) && mode !== "approval" && !mode.startsWith("ask-") && mode !== "retry-ask") {
        complete();
      }
    } else if (message.method === "review/start") {
      send({ id: message.id, result: { reviewThreadId: message.params.threadId, turn: { id: turnId(), status: "inProgress" } } });
      send({ method: "item/completed", params: { item: { id: "item_review", text: "no findings", type: "agentMessage" } } });
      send({ method: "turn/completed", params: { threadId: "thread_01", turn: { id: turnId(), status: "completed" } } });
    } else if (message.method === "thread/compact/start") {
      // Codex answers an empty result and runs the compaction as a turn of its own.
      const compaction = { id: "item_compaction", type: "contextCompaction" };
      send({ id: message.id, result: {} });
      send({ method: "turn/started", params: { threadId: message.params.threadId, turn: { id: "turn_compaction", status: "inProgress" } } });
      send({ method: "item/started", params: { item: compaction, threadId: message.params.threadId, turnId: "turn_compaction" } });
      send({ method: "item/completed", params: { item: compaction, threadId: message.params.threadId, turnId: "turn_compaction" } });
      send({ method: "turn/completed", params: { threadId: message.params.threadId, turn: { id: "turn_compaction", status: "completed" } } });
    } else if (message.method === "turn/interrupt") {
      if (mode === "dying-auth") process.exit(1);
      send({ id: message.id, result: {} });
      if (mode !== "deaf-auth" && mode !== "deaf-reconnect" && mode !== "deaf-interrupt") send({ method: "turn/completed", params: { threadId: "thread_01", turn: { id: turnId(), status: "interrupted" } } });
      if (mode === "background-interrupt") setTimeout(() => send({ method: "item/completed", params: { item: backgroundCommand("failed", 130), threadId: "thread_01", turnId: "turn_native" } }), 50);
    } else if (message.method === "account/rateLimits/read") {
      send({ id: message.id, result: { rateLimits: { primary: { resetsAt: 1791046697, usedPercent: 100, windowDurationMins: 10080 }, secondary: null } } });
    }
  }
});
`;
