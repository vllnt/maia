import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { it as effectIt } from "@effect/vitest";
import type { Connection, Turn } from "@maiaos/protocol";
import { Deferred, Effect, Fiber, Redacted, Schedule, Semaphore } from "effect";
import { constVoid } from "effect/Function";
import { TestClock } from "effect/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { makeApprovalService } from "../../approval/index.js";
import { storeGatewayKey } from "../../connection/gateway/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import { makeTestProcessResourceManager } from "../../runtime/process/resource/index.js";
import {
  type FakeGateway,
  startFakeGateway,
} from "../../testing/fake-gateway.js";
import {
  insertSession,
  openPortLeaseDatabase,
} from "../../testing/port-lease-database.js";
import type {
  ConversationPromptRun,
  ExecutorSessionActivationInput,
} from "../conversation/index.js";
import { WORKER_MCP_SERVER, WORKER_MCP_TOOLS } from "../worker-mcp/index.js";

import {
  type CodexExecutorDependencies,
  openCodexConversation,
} from "./session.js";
import { codexSessionLaunch } from "./session-launch.js";

// Emulates the subset of `codex app-server` Maia drives, logging what it sees.
const DRIVER_SOURCE = `
import { appendFileSync, writeFileSync } from "node:fs";
const [log, mode, ...argv] = process.argv.slice(2);
writeFileSync(log + ".launch", JSON.stringify({ argv, cwd: process.cwd(), env: { CODEX_HOME: process.env.CODEX_HOME ?? null, TMPDIR: process.env.TMPDIR ?? null, ...(process.env.MAIA_PORTS === undefined ? {} : { MAIA_PORTS: process.env.MAIA_PORTS }), ...(process.env.PORT === undefined ? {} : { PORT: process.env.PORT }) } }));
appendFileSync(log + ".launches", JSON.stringify({ argv, env: Object.keys(process.env).sort(), credential: process.env.MAIA_SESSION_CREDENTIAL ?? null, origin: process.env.MAIA_NODE_ORIGIN ?? null }) + "\\n");
const send = (value) => process.stdout.write(JSON.stringify(value) + "\\n");
let buffer = "";
let turns = 0;
const turnId = () => mode === "stale" ? "turn_" + turns : "turn_native";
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
      send({ method: "item/completed", params: { item: { id: "item_1", text: "final answer", type: "agentMessage" } } });
      send({ method: "turn/completed", params: { threadId: "thread_01", turn: { id: turnId(), status: "completed" } } });
    };
    if (message.id === "server_1") {
      complete();
    } else if (message.method === "initialize") {
      const version = mode === "old" ? "0.147.0" : "0.153.4";
      send({ id: message.id, result: { codexHome: "/private/codex", platformFamily: "unix", platformOs: "macos", userAgent: "maia_node/" + version + " (test)" } });
    } else if (message.method === "account/read") {
      send({ id: message.id, result: mode === "signed-out" ? { account: null, requiresOpenaiAuth: true } : { account: { type: "chatgpt", planType: "pro" }, requiresOpenaiAuth: true } });
    } else if (message.method === "mcpServerStatus/list") {
      send({ id: message.id, result: { data: mode === "mcp-collision" ? [{ name: "maia_worker" }] : mode.startsWith("mcp") ? [{ name: "railway" }, { name: "odd.name" }] : [], nextCursor: null } });
    } else if (message.method === "thread/start" || message.method === "thread/resume") {
      send({ id: message.id, result: { thread: { id: message.params.threadId ?? "thread_01" } } });
      if (mode === "mcp-worker") send({ method: "mcpServer/startupStatus/updated", params: { name: "maia_worker", status: "ready" } });
      if (mode === "mcp-leak") send({ method: "mcpServer/startupStatus/updated", params: { name: "railway", status: "starting" } });
    } else if (message.method === "turn/start") {
      turns += 1;
      send({ id: message.id, result: { turn: { id: turnId(), status: "inProgress" } } });
      if (mode === "approval") send({ id: "server_1", method: "item/commandExecution/requestApproval", params: {} });
      const ids = { threadId: "thread_01", turnId: "turn_native" };
      if (mode === "ask-command") send({ id: "server_1", method: "item/commandExecution/requestApproval", params: { ...ids, command: "touch /tmp/outside", cwd: "/work", itemId: "call_1", reason: "Writes outside the worktree.", startedAtMs: 1 } });
      if (mode === "ask-patch") {
        send({ method: "item/started", params: { ...ids, item: { changes: [{ diff: "first note\\n", kind: { type: "add" }, path: "/work/notes.txt" }], id: "call_patch", status: "inProgress", type: "fileChange" } } });
        send({ id: "server_1", method: "item/fileChange/requestApproval", params: { ...ids, itemId: "call_patch", startedAtMs: 1 } });
      }
      if (mode === "ask-unseen-patch") send({ id: "server_1", method: "item/fileChange/requestApproval", params: { ...ids, itemId: "call_unseen", startedAtMs: 1 } });
      if (mode === "ask-question") send({ id: "server_1", method: "item/tool/requestUserInput", params: { ...ids, isBlocking: true, itemId: "call_q", questions: [{ header: "Database", id: "db", options: [{ description: "", label: "Postgres" }, { description: "", label: "SQLite" }], question: "Which one?" }] } });
      const fail = (error, willRetry, id = turnId()) => send({ method: "error", params: { error, threadId: "thread_01", turnId: id, willRetry } });
      const refusedRetry = { codexErrorInfo: { httpConnectionFailed: { httpStatusCode: 401 } }, message: "Reconnecting... 1/5" };
      const lostRetry = { codexErrorInfo: { responseStreamConnectionFailed: { httpStatusCode: null } }, message: "Reconnecting... waiting for network" };
      if (mode === "unauthorized") {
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
        send({ method: "item/completed", params: { item: { id: "item_old", text: "stale answer", type: "agentMessage" }, threadId: "thread_01", turnId: "turn_1" } });
        complete();
      } else if (mode === "retry-ask") {
        fail(lostRetry, true);
        send({ id: "server_1", method: "item/commandExecution/requestApproval", params: { ...ids, command: "touch /tmp/outside", cwd: "/work", itemId: "call_1", reason: "Writes outside the worktree.", startedAtMs: 1 } });
      } else if (mode === "reconnect") {
        fail({ codexErrorInfo: { responseStreamConnectionFailed: { httpStatusCode: null } }, message: "Reconnecting... waiting for network" }, true);
        fail({ codexErrorInfo: { responseStreamConnectionFailed: { httpStatusCode: null } }, message: "Reconnecting... waiting for network" }, true);
      } else if (mode === "limit") {
        send({ method: "error", params: { error: { codexErrorInfo: "usageLimitExceeded", message: "limit" }, threadId: "thread_01", turnId: "turn_native", willRetry: false } });
        send({ method: "turn/completed", params: { threadId: "thread_01", turn: { id: "turn_native", status: "failed" } } });
      } else if (mode !== "interrupt" && mode !== "approval" && !mode.startsWith("ask-") && mode !== "retry-ask") {
        complete();
      }
    } else if (message.method === "turn/interrupt") {
      if (mode === "dying-auth") process.exit(1);
      send({ id: message.id, result: {} });
      if (mode !== "deaf-auth") send({ method: "turn/completed", params: { threadId: "thread_01", turn: { id: turnId(), status: "interrupted" } } });
    } else if (message.method === "account/rateLimits/read") {
      send({ id: message.id, result: { rateLimits: { primary: { resetsAt: 1791046697, usedPercent: 100, windowDurationMins: 10080 }, secondary: null } } });
    }
  }
});
`;

// Emulates Codex on a custom model_provider: it reads the -c overrides and
// sends each turn to base_url/responses with the key from env_key.
const GATEWAY_DRIVER_SOURCE = `
import { appendFileSync, writeFileSync } from "node:fs";
const [log, ...argv] = process.argv.slice(2);
const tomlString = (value) => /^"[^"]*"$/.test(value) ? JSON.parse(value) : value;
const overrides = Object.fromEntries(argv.flatMap((value, index) => argv[index - 1] === "-c" ? [[value.slice(0, value.indexOf("=")), tomlString(value.slice(value.indexOf("=") + 1))]] : []));
const provider = "model_providers." + overrides.model_provider;
const { __CF_USER_TEXT_ENCODING: _darwin, ...env } = process.env;
writeFileSync(log + ".launch", JSON.stringify({ argv, env: { ...env, MAIA_GATEWAY_API_KEY: env.MAIA_GATEWAY_API_KEY === undefined ? undefined : "<redacted>" } }));
const send = (value) => process.stdout.write(JSON.stringify(value) + "\\n");
let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  const lines = buffer.split("\\n");
  buffer = lines.pop() ?? "";
  for (const line of lines) {
    const message = JSON.parse(line);
    appendFileSync(log, line + "\\n");
    if (message.method === "initialize") {
      send({ id: message.id, result: { codexHome: process.env.CODEX_HOME, platformFamily: "unix", platformOs: "macos", userAgent: "maia_node/0.153.4 (test)" } });
    } else if (message.method === "account/read") {
      send({ id: message.id, result: { account: null, requiresOpenaiAuth: overrides.model_provider === undefined } });
    } else if (message.method === "mcpServerStatus/list") {
      send({ id: message.id, result: { data: [], nextCursor: null } });
    } else if (message.method === "thread/start") {
      send({ id: message.id, result: { thread: { id: "thread_gw" } } });
    } else if (message.method === "turn/start") {
      send({ id: message.id, result: { turn: { id: "turn_gw", status: "inProgress" } } });
      void fetch(overrides[provider + ".base_url"] + "/responses", {
        body: JSON.stringify({ input: message.params.input, model: overrides.model }),
        headers: { authorization: "Bearer " + process.env[overrides[provider + ".env_key"]], "content-type": "application/json" },
        method: "POST",
      }).then(() => {
        send({ method: "item/completed", params: { item: { id: "item_1", text: "from gateway", type: "agentMessage" } } });
        send({ method: "turn/completed", params: { threadId: "thread_gw", turn: { id: "turn_gw", status: "completed" } } });
      });
    }
  }
});
`;

let mcpBinDirectory = "";
let directory = "";
let driverPath = "";
let gatewayDriverPath = "";

beforeAll(async () => {
  mcpBinDirectory = await realpath(
    await mkdtemp(join(tmpdir(), "maia-mcp-bin-")),
  );
  await symlink(
    fileURLToPath(
      new URL("../../../../../apps/cli/dist/bin/maia.mjs", import.meta.url),
    ),
    join(mcpBinDirectory, "maia"),
  );
  directory = await realpath(
    await mkdtemp(join(tmpdir(), "maia-codex-session-")),
  );
  driverPath = join(directory, "driver.mjs");
  await writeFile(driverPath, DRIVER_SOURCE, { encoding: "utf8", mode: 0o600 });
  gatewayDriverPath = join(directory, "gateway-driver.mjs");
  await writeFile(gatewayDriverPath, GATEWAY_DRIVER_SOURCE, {
    encoding: "utf8",
    mode: 0o600,
  });
});

afterAll(async () => {
  await rm(mcpBinDirectory, { force: true, recursive: true });
  await rm(directory, { force: true, recursive: true });
});

const connection = (root: string): Connection => ({
  configRoot: { kind: "maia-managed", path: join(root, "account") },
  connectionId: "connection_01",
  createdAt: "2026-09-29T20:00:00.000Z",
  executor: "codex-cli",
  limitedUntil: JSON.parse("null") as null,
  maxConcurrentSessions: 2,
  name: "codex-work",
  revision: "1",
  schemaVersion: "maia.connection/v1",
  state: "enabled",
  updatedAt: "2026-09-29T20:00:00.000Z",
});

const noQueuedTurns: Turn[] = [];

const observe = (
  conversation: Effect.Success<ReturnType<typeof openCodexConversation>>,
) => conversation.observe ?? Effect.die(new Error("Codex must be observable."));

/** The error a turn failed with; a settled turn fails the test. */
const failureOf = (run: ConversationPromptRun) =>
  Effect.flip(
    run.settled.pipe(
      Effect.flatMap(() => Effect.die(new Error("The turn settled."))),
    ),
  );

/** Waits until the fake app-server logged a request with this method. */
const receivedMethods = (log: string) =>
  received(log).then((messages) => messages.map((message) => message.method));

const untilReceived = (log: string, method: string) =>
  Effect.promise(() =>
    expect.poll(() => receivedMethods(log)).toContain(method),
  );

/** Resolves to the failure code of a settled turn, or "settled" on success. */
const settledCode = (run: ConversationPromptRun) =>
  Effect.result(run.settled).pipe(
    Effect.map((result) =>
      result._tag === "Failure" ? result.failure.code : "settled",
    ),
  );

const activation = (
  root: string,
  resume?: ExecutorSessionActivationInput["request"],
): ExecutorSessionActivationInput => ({
  access: "read",
  activationAttemptId: "launching:attempt",
  commandId: "command_codex_session",
  executor: { connectionId: "connection_01", kind: "codex-cli" },
  nodePrivateRoot: join(root, "state"),
  onFailed: () => Effect.void,
  onStarted: () => Effect.void,
  request: resume ?? { kind: "start" },
  sessionId: "session_codex",
  turns: {
    beforeDispatch: () => Effect.void,
    claimNext: () => Effect.sync(() => noQueuedTurns.shift()),
    onCompleted: () => Effect.void,
    onFailed: () => Effect.void,
    onInterrupted: () => Effect.void,
    onStarted: () => Effect.void,
  },
  workingDirectory: directory,
  workspaceId: "workspace_codex",
});

type Harness = {
  readonly limits: { connectionId: string; limitedUntil: string }[];
  readonly log: string;
  readonly root: string;
};

const setup = async (mode: string) => {
  const root = await mkdtemp(join(directory, `${mode}-`));
  const harness: Harness = { limits: [], log: join(root, "driver.log"), root };
  const dependencies: CodexExecutorDependencies = {
    environment: Object.fromEntries([
      ...Object.entries(process.env),
      ["CODEX_HOME", "/must/not/leak"],
      ["PATH", `${mcpBinDirectory}:/usr/bin:/bin`],
    ]),
    maiaVersion: "0.0.0",
    manager: makeTestProcessResourceManager().manager,
    readConnection: () => Effect.succeed(connection(root)),
    recordLimit: (input) =>
      Effect.sync(() => {
        harness.limits.push({ ...input });
      }),
    resolveExecutable: () =>
      Effect.succeed({
        executable: process.execPath,
        prefixArguments: [driverPath, harness.log, mode],
      }),
    sessionCredential: () =>
      Effect.succeed({
        ["MAIA_NODE_ORIGIN"]: "http://127.0.0.1:41999",
        ["MAIA_SESSION_CREDENTIAL"]: "c".repeat(43),
      }),
  };
  return { dependencies, harness };
};

const received = async (log: string) => {
  const text = await readFile(log, "utf8");
  return text
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as { method?: string; params?: unknown });
};

const withConversation = <TValue>(
  mode: string,
  use: (
    conversation: Effect.Success<ReturnType<typeof openCodexConversation>>,
    harness: Harness,
  ) => Effect.Effect<TValue, NodeRuntimeError>,
  request?: ExecutorSessionActivationInput["request"],
) =>
  setup(mode).then(({ dependencies, harness }) =>
    Effect.runPromise(
      Effect.scoped(
        openCodexConversation({
          activation: activation(harness.root, request),
          dependencies,
        }).pipe(Effect.flatMap((conversation) => use(conversation, harness))),
      ),
    ).then((value) => ({ harness, value })),
  );

/** The app-server arguments one launch of this access used. */
const launchArguments = async (
  access: ExecutorSessionActivationInput["access"],
): Promise<string[]> => {
  const { dependencies, harness } = await setup("mcp");
  await Effect.runPromise(
    Effect.scoped(
      openCodexConversation({
        activation: { ...activation(harness.root), access },
        dependencies,
      }),
    ),
  );
  return (
    JSON.parse(await readFile(`${harness.log}.launch`, "utf8")) as {
      argv: string[];
    }
  ).argv;
};

describe("Codex app-server Session conversation", () => {
  it("launches the account's app-server and settles a turn with the final message", async () => {
    const { harness, value } = await withConversation("happy", (conversation) =>
      conversation
        .prompt({
          message: "summarize",
          requestId: "codex.turn.1",
          turnId: "turn_1",
        })
        .pipe(
          Effect.flatMap((run) => run.settled),
          Effect.flatMap((settled) =>
            observe(conversation).pipe(
              Effect.map((observed) => ({ conversation, observed, settled })),
            ),
          ),
        ),
    );
    expect(value.settled).toEqual({ responseText: "final answer" });
    expect(value.observed.activity).toMatchObject({
      declinedRequests: 0,
      eventCount: 7,
      lastEventKind: "turn/completed",
    });
    expect(value.observed.process).not.toBeNull();
    expect(value.conversation.binding).toEqual({
      runtimeSessionId: "thread_01",
      runtimeThreadId: "thread_01",
    });
    expect(value.conversation.executableVersion).toBe("0.153.4");
    const launchText = await readFile(`${harness.log}.launch`, "utf8");
    const launch = JSON.parse(launchText);
    expect(launch.argv).toEqual(
      expect.arrayContaining([
        "app-server",
        "--stdio",
        'default_permissions="maia-read"',
        "mcp_servers={}",
      ]),
    );
    expect(launch.env).toEqual(
      Object.fromEntries([
        ["CODEX_HOME", join(harness.root, "account")],
        [
          "TMPDIR",
          join(
            harness.root,
            "state",
            "harness",
            "codex",
            "session_codex",
            "tmp",
          ),
        ],
      ]),
    );
    const methods = await received(harness.log);
    expect(methods.map((message) => message.method)).toEqual([
      "initialize",
      "initialized",
      "account/read",
      "mcpServerStatus/list",
      "initialize",
      "initialized",
      "account/read",
      "thread/start",
      "turn/start",
    ]);
    expect(methods[7]?.params).toEqual({
      approvalPolicy: "never",
      cwd: directory,
    });
  });

  it("disables every configured MCP server by name and the out-of-profile capabilities", async () => {
    const { harness } = await withConversation("mcp", () => Effect.void);
    const launch = JSON.parse(
      await readFile(`${harness.log}.launch`, "utf8"),
    ) as { argv: string[] };
    expect(launch.argv).toEqual(
      expect.arrayContaining([
        "mcp_servers.railway.enabled=false",
        'mcp_servers."odd.name".enabled=false',
        'web_search="disabled"',
        "computer_use",
        "hooks",
      ]),
    );
    expect(launch.argv[launch.argv.indexOf("hooks") - 1]).toBe("--disable");
  });

  it("runs a reading worker on maia-read and a coding worker on maia-write", async () => {
    const [reading, coding] = await Promise.all([
      launchArguments("read"),
      launchArguments("write"),
    ]);
    expect(reading).toContain('default_permissions="maia-read"');
    expect(reading.join(" ")).not.toContain("maia-write");
    expect(coding).toEqual(
      expect.arrayContaining([
        'permissions.maia-write.extends=":read-only"',
        'permissions.maia-write.filesystem={":root"="deny",":minimal"="read",":workspace_roots"={"."="write"}}',
        'default_permissions="maia-write"',
        'web_search="disabled"',
      ]),
    );
    expect(coding.join(" ")).not.toContain("maia-read");
  });

  it("ends the Session when Codex starts an MCP server anyway", async () => {
    const { value } = await withConversation("mcp-leak", (conversation) =>
      Effect.flip(conversation.failure),
    );
    expect(value.code).toBe("configuration_invalid");
  });

  it("fails closed for a signed-out account and an unqualified Codex version", async () => {
    await expect(
      withConversation("signed-out", () => Effect.void),
    ).rejects.toMatchObject({ code: "authentication_failed" });
    await expect(
      withConversation("old", () => Effect.void),
    ).rejects.toMatchObject({ code: "configuration_invalid" });
  });

  it("records a vendor usage limit on the account and fails the turn", async () => {
    const { harness, value } = await withConversation("limit", (conversation) =>
      conversation
        .prompt({
          message: "work",
          requestId: "codex.turn.2",
          turnId: "turn_2",
        })
        .pipe(Effect.flatMap(settledCode)),
    );
    expect(value).toBe("saturated");
    expect(harness.limits).toEqual([
      {
        connectionId: "connection_01",
        limitedUntil: new Date(1_791_046_697 * 1000).toISOString(),
      },
    ]);
  });

  it("fails a turn Codex refused with a reason that never repeats the provider's text", async () => {
    const { value } = await withConversation("unauthorized", (conversation) =>
      conversation
        .prompt({
          message: "work",
          requestId: "codex.turn.401",
          turnId: "turn_01",
        })
        .pipe(Effect.flatMap(failureOf)),
    );
    expect(value.failure).toEqual({
      code: "authentication_failed",
      message:
        "The model provider rejected the credentials (HTTP 401). Check the Connection's sign-in or API key.",
    });
    expect(JSON.stringify(value.failure)).not.toContain("sk-");
  });

  it("fails at once and interrupts Codex when it retries a refused credential", async () => {
    const { value } = await withConversation(
      "auth-retry",
      (conversation, harness) =>
        conversation
          .prompt({
            message: "work",
            requestId: "codex.turn.auth",
            turnId: "turn_01",
          })
          .pipe(
            Effect.flatMap(failureOf),
            Effect.tap(() => untilReceived(harness.log, "turn/interrupt")),
          ),
    );
    expect(value.failure?.code).toBe("authentication_failed");
  });

  it("interrupts the native turn and declines vendor approval requests", async () => {
    const interrupted = await withConversation("interrupt", (conversation) =>
      conversation
        .prompt({
          message: "long work",
          requestId: "codex.turn.3",
          turnId: "turn_3",
        })
        .pipe(
          Effect.tap((run) => run.interrupt ?? Effect.void),
          Effect.flatMap(settledCode),
        ),
    );
    expect(interrupted.value).toBe("transport_failed");
    const sent = await received(interrupted.harness.log);
    expect(sent.at(-1)).toMatchObject({
      method: "turn/interrupt",
      params: { threadId: "thread_01", turnId: "turn_native" },
    });
    const approval = await withConversation("approval", (conversation) =>
      conversation
        .prompt({
          message: "try something",
          requestId: "codex.turn.4",
          turnId: "turn_4",
        })
        .pipe(
          Effect.flatMap((run) => run.settled),
          Effect.andThen(observe(conversation)),
        ),
    );
    expect(approval.value.activity.declinedRequests).toBe(1);
    const replies = await received(approval.harness.log);
    expect(replies).toContainEqual(
      expect.objectContaining({
        error: expect.objectContaining({ code: -32_000 }),
        id: "server_1",
      }),
    );
  });

  it("announces the Session's leased ports as MAIA_PORTS and leaves PORT alone", async () => {
    const { dependencies, harness } = await setup("happy");
    const leased: string[] = [];
    await Effect.runPromise(
      Effect.scoped(
        openCodexConversation({
          activation: activation(harness.root),
          dependencies: {
            ...dependencies,
            environment: Object.fromEntries([
              ...Object.entries(dependencies.environment),
              ["PORT", "3000"],
            ]),
            leasedPorts: (sessionId) =>
              Effect.sync(() => {
                leased.push(sessionId);
                return [41_001, 41_002];
              }),
          },
        }),
      ),
    );
    expect(leased).toEqual(["session_codex"]);
    const launch = JSON.parse(
      await readFile(`${harness.log}.launch`, "utf8"),
    ) as { readonly env: Readonly<Record<string, unknown>> };
    expect(launch.env).toMatchObject(
      Object.fromEntries([["MAIA_PORTS", "41001,41002"]]),
    );
    expect(launch.env).not.toHaveProperty("PORT");
  });

  it("hands the real launch, never the discovery app-server or argv, the Session's own credential", async () => {
    const { dependencies, harness } = await setup("happy");
    const minted: string[] = [];
    await Effect.runPromise(
      Effect.scoped(
        openCodexConversation({
          activation: activation(harness.root),
          dependencies: {
            ...dependencies,
            sessionCredential: (sessionId) =>
              Effect.sync(() => {
                minted.push(sessionId);
                return Object.fromEntries([
                  ["MAIA_NODE_ORIGIN", "http://127.0.0.1:41999"],
                  ["MAIA_SESSION_CREDENTIAL", "c".repeat(43)],
                ]);
              }),
          },
        }),
      ),
    );
    expect(minted).toEqual(["session_codex"]);
    const logged = await readFile(`${harness.log}.launches`, "utf8");
    const launches = logged
      .trim()
      .split("\n")
      .map(
        (line) =>
          JSON.parse(line) as {
            readonly argv: readonly string[];
            readonly credential?: string;
            readonly env: readonly string[];
            readonly origin?: string;
          },
      );
    expect(launches).toHaveLength(2);
    expect(launches[0]?.credential ?? undefined).toBeUndefined();
    expect(launches[0]?.origin ?? undefined).toBeUndefined();
    expect(launches[1]).toMatchObject({
      credential: "c".repeat(43),
      origin: "http://127.0.0.1:41999",
    });
    expect(launches.flatMap((launch) => launch.argv).join(" ")).not.toContain(
      "c".repeat(43),
    );
    expect(launches[1]?.env.filter((key) => key.startsWith("MAIA_"))).toEqual([
      "MAIA_NODE_ORIGIN",
      "MAIA_SESSION_CREDENTIAL",
    ]);
  });

  it("does not launch when its credential cannot be minted", async () => {
    const { dependencies, harness } = await setup("happy");
    const failure = await Effect.runPromise(
      Effect.flip(
        Effect.scoped(
          openCodexConversation({
            activation: activation(harness.root),
            dependencies: {
              ...dependencies,
              sessionCredential: () =>
                Effect.fail(
                  makeNodeRuntimeError(
                    "storage_conflict",
                    "A Session that has ended gets no credential.",
                  ),
                ),
            },
          }),
        ),
      ),
    );
    expect(failure.code).toBe("storage_conflict");
    const logged = await readFile(`${harness.log}.launches`, "utf8");
    expect(logged.trim().split("\n")).toHaveLength(1);
  });

  it("asks the process host to deny the Session tree reads of the runtime directory and auth file", async () => {
    const { dependencies, harness } = await setup("happy");
    const readDenials = ["/run/user/1000/maia/abc", "/home/u/.maia/auth.json"];
    const launch = codexSessionLaunch({
      activation: activation(harness.root),
      base: dependencies.environment,
      connection: connection(harness.root),
      disabledMcpServers: [],
      executable: "/usr/bin/codex",
      prefixArguments: [],
      readDenials,
    });
    expect(launch.readDenials).toEqual(readDenials);
    expect(
      codexSessionLaunch({
        activation: activation(harness.root),
        base: dependencies.environment,
        connection: connection(harness.root),
        disabledMcpServers: [],
        executable: "/usr/bin/codex",
        prefixArguments: [],
        readDenials: [],
      }),
    ).not.toHaveProperty("readDenials");
  });

  it("resumes the recorded thread after a restart", async () => {
    const { harness, value } = await withConversation(
      "happy",
      (conversation) => Effect.succeed(conversation.binding),
      {
        kind: "resume",
        runtimeSessionId: "thread_saved",
        runtimeThreadId: "thread_saved",
      },
    );
    expect(value.runtimeThreadId).toBe("thread_saved");
    const methods = await received(harness.log);
    expect(methods.at(-1)).toMatchObject({
      method: "thread/resume",
      params: { threadId: "thread_saved" },
    });
  });
});

const GATEWAY_KEY = "gw_codex_key_0123456789";

/** Every file under a root that holds the text, as paths relative to it. */
const filesContaining = async (root: string, text: string) => {
  const entries = await readdir(root, { recursive: true, withFileTypes: true });
  const files = entries.filter((entry) => entry.isFile());
  const contents = await Promise.all(
    files.map(async (entry) => ({
      path: join(entry.parentPath, entry.name).slice(root.length + 1),
      text: await readFile(join(entry.parentPath, entry.name), "utf8"),
    })),
  );
  return contents
    .filter((file) => file.text.includes(text))
    .map((file) => file.path);
};

const gatewaySetup = async (
  fake: FakeGateway,
  state: "disabled" | "enabled",
) => {
  const { dependencies, harness } = await setup("gateway");
  const accountRoot = join(harness.root, "account");
  await mkdir(accountRoot, { mode: 0o700 });
  await Effect.runPromise(
    storeGatewayKey(accountRoot, Redacted.make(GATEWAY_KEY)),
  );
  const record: Connection = {
    ...connection(harness.root),
    connectionId: "connection_gateway",
    executor: "gateway",
    gateway: { baseUrl: fake.baseUrl },
    state,
  };
  return {
    activation: {
      ...activation(harness.root),
      executor: {
        connectionId: "connection_gateway",
        kind: "codex-cli",
        model: "openai/gpt-5",
      },
    } satisfies ExecutorSessionActivationInput,
    dependencies: {
      ...dependencies,
      readConnection: () => Effect.succeed(record),
      resolveExecutable: () =>
        Effect.succeed({
          executable: process.execPath,
          prefixArguments: [gatewayDriverPath, harness.log],
        }),
    } satisfies CodexExecutorDependencies,
    harness,
  };
};

describe("Codex reconnecting to an unreachable provider", () => {
  effectIt.effect(
    "fails the turn after a retry window with no progress and interrupts Codex",
    () =>
      Effect.gen(function* () {
        const { dependencies, harness } = yield* Effect.promise(() =>
          setup("reconnect"),
        );
        const retried = yield* Deferred.make<true>();
        const conversation = yield* openCodexConversation({
          activation: activation(harness.root),
          dependencies,
          items: {
            itemCompleted: constVoid,
            itemDelta: constVoid,
            itemStarted: ({ item }) => {
              if (item.kind === "error")
                Deferred.doneUnsafe(retried, Effect.succeed(true));
            },
          },
        });
        const run = yield* conversation.prompt({
          message: "work",
          requestId: "codex.turn.reconnect",
          turnId: "turn_01",
        });
        const settled = yield* Effect.forkChild(failureOf(run));
        yield* Deferred.await(retried);
        yield* TestClock.adjust("29 seconds");
        const early = yield* Fiber.await(settled).pipe(
          Effect.timeoutOption("0 millis"),
        );
        yield* TestClock.adjust("1 second");
        const failure = yield* Fiber.join(settled);

        expect(early._tag).toBe("None");
        expect(failure.failure).toEqual({
          code: "connection_failed",
          message: "Codex could not reach the model provider.",
        });
        yield* untilReceived(harness.log, "turn/interrupt");
      }).pipe(Effect.scoped),
    30_000,
  );
});

describe("Codex turns Maia fails while Codex still runs them", () => {
  it("keeps a turn whose retry text only mentions a 401", async () => {
    const { value } = await withConversation("stale-401-text", (conversation) =>
      conversation
        .prompt({
          message: "work",
          requestId: "codex.turn.t",
          turnId: "turn_t",
        })
        .pipe(Effect.flatMap((run) => run.settled)),
    );
    expect(value).toEqual({ responseText: "final answer" });
  });

  it("never lets a late record of an ended turn reach the next turn", async () => {
    const { value } = await withConversation("stale", (conversation) =>
      Effect.gen(function* () {
        const first = yield* conversation
          .prompt({
            message: "one",
            requestId: "codex.turn.a",
            turnId: "turn_a",
          })
          .pipe(Effect.flatMap(failureOf));
        const second = yield* conversation
          .prompt({
            message: "two",
            requestId: "codex.turn.b",
            turnId: "turn_b",
          })
          .pipe(Effect.flatMap((run) => run.settled));
        return { first: first.code, second };
      }),
    );
    expect(value).toEqual({
      first: "authentication_failed",
      second: { responseText: "final answer" },
    });
  });

  effectIt.effect(
    "leaves the outcome unknown when Codex does not confirm it stopped",
    () =>
      Effect.gen(function* () {
        const { dependencies, harness } = yield* Effect.promise(() =>
          setup("deaf-auth"),
        );
        const conversation = yield* openCodexConversation({
          activation: activation(harness.root),
          dependencies,
        });
        const run = yield* conversation.prompt({
          message: "work",
          requestId: "codex.turn.deaf",
          turnId: "turn_01",
        });
        const settled = yield* Effect.forkChild(failureOf(run));
        yield* untilReceived(harness.log, "turn/interrupt");
        yield* TestClock.adjust("10 seconds");
        const failure = yield* Fiber.join(settled);

        expect(failure.code).toBe("deadline_exceeded");
        expect(failure.failure?.code).toBe("authentication_failed");
      }).pipe(Effect.scoped),
    30_000,
  );

  it("keeps the outcome unknown when Codex dies instead of confirming the stop", async () => {
    const { value } = await withConversation("dying-auth", (conversation) =>
      conversation
        .prompt({
          message: "work",
          requestId: "codex.turn.d",
          turnId: "turn_d",
        })
        .pipe(Effect.flatMap(failureOf)),
    );
    expect(value.code).not.toBe("authentication_failed");
    expect(value.failure).toBeUndefined();
  });

  effectIt.effect(
    "never fails a turn whose request waits on a person after a retry",
    () =>
      Effect.gen(function* () {
        const asking = yield* Effect.promise(() =>
          askingConversation("retry-ask"),
        );
        const conversation = yield* openCodexConversation({
          activation: asking.activation,
          dependencies: asking.dependencies,
        });
        const run = yield* conversation.prompt({
          message: "do it",
          requestId: "codex.turn.wait",
          turnId: "turn_wait",
        });
        const settled = yield* Effect.forkChild(Effect.result(run.settled));
        yield* Effect.promise(() =>
          expect
            .poll(async () => {
              const listed = await Effect.runPromise(
                asking.approvals.list({ limit: 10 }),
              );
              return listed.items.length;
            })
            .toBe(1),
        );
        yield* TestClock.adjust("31 seconds");
        const early = yield* Fiber.await(settled).pipe(
          Effect.timeoutOption("0 millis"),
        );

        expect(early._tag).toBe("None");
        expect(
          yield* Effect.promise(() => receivedMethods(asking.harness.log)),
        ).not.toContain("turn/interrupt");
      }).pipe(Effect.scoped),
    30_000,
  );
});

describe("Codex Session on a gateway Connection", () => {
  let fake: FakeGateway | undefined;
  afterAll(async () => {
    await fake?.close();
  });

  it("sends each turn to the gateway's Responses API with the key from its variable", async () => {
    fake = await startFakeGateway();
    const context = await gatewaySetup(fake, "enabled");
    const settled = await Effect.runPromise(
      Effect.scoped(
        openCodexConversation({
          activation: context.activation,
          dependencies: context.dependencies,
        }).pipe(
          Effect.flatMap((conversation) =>
            conversation.prompt({
              message: "hi",
              requestId: "codex.turn.gw",
              turnId: "turn_gw",
            }),
          ),
          Effect.flatMap((run) => run.settled),
        ),
      ),
    );
    expect(settled).toEqual({ responseText: "from gateway" });
    expect(
      fake.requests.map(({ authorization, method, path }) => ({
        authorization,
        method,
        path,
      })),
    ).toEqual([
      {
        authorization: `Bearer ${GATEWAY_KEY}`,
        method: "POST",
        path: "/v1/responses",
      },
    ]);
    expect(JSON.parse(fake.requests[0]?.body ?? "{}")).toMatchObject({
      model: "openai/gpt-5",
    });
    const launch = JSON.parse(
      await readFile(`${context.harness.log}.launch`, "utf8"),
    ) as {
      readonly argv: readonly string[];
      readonly env: Record<string, string>;
    };
    const home = join(
      context.harness.root,
      "state",
      "harness",
      "codex",
      "session_codex",
    );
    expect(launch.env).toMatchObject(
      Object.fromEntries([
        ["CODEX_HOME", join(home, "home")],
        ["MAIA_GATEWAY_API_KEY", "<redacted>"],
        ["TMPDIR", join(home, "tmp")],
      ]),
    );
    expect(
      Object.keys(launch.env).filter(
        (name) => !["HOME", "LANG", "LC_ALL", "PATH", "USER"].includes(name),
      ),
    ).toEqual([
      "TMPDIR",
      "CODEX_HOME",
      "MAIA_GATEWAY_API_KEY",
      "MAIA_NODE_ORIGIN",
      "MAIA_SESSION_CREDENTIAL",
    ]);
    expect(launch.argv.join(" ")).not.toContain(GATEWAY_KEY);
    expect(await filesContaining(context.harness.root, GATEWAY_KEY)).toEqual([
      join("account", "gateway-key"),
    ]);
    expect(context.harness.limits).toEqual([]);
  });

  it("fails closed when the gateway Connection is disabled", async () => {
    fake ??= await startFakeGateway();
    const before = fake.requests.length;
    const context = await gatewaySetup(fake, "disabled");
    await expect(
      Effect.runPromise(
        Effect.scoped(
          openCodexConversation({
            activation: context.activation,
            dependencies: context.dependencies,
          }),
        ),
      ),
    ).rejects.toMatchObject({ code: "configuration_invalid" });
    expect(fake.requests).toHaveLength(before);
  });
});

/** A coding Session whose requests wait in the Node's real approval store. */
const askingConversation = async (mode: string) => {
  const { dependencies, harness } = await setup(mode);
  const database = openPortLeaseDatabase();
  insertSession(database, "session_codex");
  const approvals = makeApprovalService({
    database,
    semaphore: Effect.runSync(Semaphore.make(1)),
  });
  return {
    activation: { ...activation(harness.root), access: "write" as const },
    approvals,
    dependencies: { ...dependencies, approvals },
    harness,
  };
};

type Asking = Awaited<ReturnType<typeof askingConversation>>;

const pendingIn = (asking: Asking) =>
  Effect.gen(function* () {
    const listed = yield* asking.approvals.list({ limit: 10 });
    const [first] = listed.items;
    if (first === undefined) return yield* Effect.fail("none pending");
    return first;
  }).pipe(
    Effect.retry({ schedule: Schedule.spaced("10 millis"), times: 500 }),
    Effect.orDie,
  );

/** Prompts once; `decide` answers the request the turn raised, or an interrupt ends the turn. */
const askedTurn = (
  asking: Asking,
  decide: (
    approval: Effect.Success<ReturnType<typeof pendingIn>>,
  ) => Effect.Effect<unknown, unknown>,
  options: { readonly interrupt?: boolean } = {},
) =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const conversation = yield* openCodexConversation({
          activation: asking.activation,
          dependencies: asking.dependencies,
        });
        const run = yield* conversation.prompt({
          message: "do it",
          requestId: "codex.turn.ask",
          turnId: "turn_ask",
        });
        const approval = yield* pendingIn(asking);
        yield* Effect.orDie(decide(approval));
        if (options.interrupt === true)
          yield* Effect.orDie(run.interrupt ?? Effect.void);
        const settled = yield* Effect.result(run.settled);
        return { approval, settled: settled._tag };
      }),
    ),
  );

const replyTo = async (asking: Asking) => {
  const messages = await received(asking.harness.log);
  return messages.find(
    (message) => (message as { id?: unknown }).id === "server_1",
  );
};

const respondWith =
  (asking: Asking, decision: "approve" | "approve_for_session" | "deny") =>
  (approval: Effect.Success<ReturnType<typeof pendingIn>>) =>
    asking.approvals.respond("actor_local_user", {
      approvalId: approval.approvalId,
      commandId: `command_${decision}`,
      decision,
      requestDigest: approval.requestDigest,
    });

describe("Codex worker approvals", () => {
  it("asks on request only for a coding worker with a person to answer", async () => {
    const asking = await askingConversation("happy");
    await Effect.runPromise(
      Effect.scoped(
        openCodexConversation({
          activation: asking.activation,
          dependencies: asking.dependencies,
        }),
      ),
    );
    const sent = await received(asking.harness.log);
    expect(
      sent.find((message) => message.method === "thread/start")?.params,
    ).toEqual({ approvalPolicy: "on-request", cwd: directory });
  });

  it("declines every request of a reading worker without asking anyone", async () => {
    const asking = await askingConversation("ask-command");
    const settled = await Effect.runPromise(
      Effect.scoped(
        openCodexConversation({
          activation: { ...asking.activation, access: "read" },
          dependencies: asking.dependencies,
        }).pipe(
          Effect.flatMap((conversation) =>
            conversation.prompt({
              message: "do it",
              requestId: "codex.turn.read",
              turnId: "turn_read",
            }),
          ),
          Effect.flatMap((run) => run.settled),
        ),
      ),
    );
    expect(settled.responseText).toBe("final answer");
    expect(await replyTo(asking)).toMatchObject({
      error: { code: -32_000 },
      id: "server_1",
    });
    const listed = await Effect.runPromise(
      asking.approvals.list({ limit: 10, pendingOnly: false }),
    );
    expect(listed.items).toEqual([]);
  });

  it("holds a command for a person and resumes the turn with the approval", async () => {
    const asking = await askingConversation("ask-command");
    const { approval, settled } = await askedTurn(
      asking,
      respondWith(asking, "approve"),
    );
    expect(approval).toMatchObject({
      executor: "codex-cli",
      forSessionOffered: true,
      kind: "command",
      reason: "Writes outside the worktree.",
      sessionId: "session_codex",
      summary: "touch /tmp/outside\n(in /work)",
      turnId: "turn_ask",
    });
    expect(settled).toBe("Success");
    expect(await replyTo(asking)).toEqual({
      id: "server_1",
      result: { decision: "accept" },
    });
  });

  it("declines a command a person denies", async () => {
    const asking = await askingConversation("ask-command");
    await askedTurn(asking, respondWith(asking, "deny"));
    expect(await replyTo(asking)).toEqual({
      id: "server_1",
      result: { decision: "decline" },
    });
  });

  it("shows a patch by file and digest, and accepts it for the Session", async () => {
    const asking = await askingConversation("ask-patch");
    const { approval } = await askedTurn(
      asking,
      respondWith(asking, "approve_for_session"),
    );
    expect(approval.kind).toBe("file_change");
    expect(approval.summary).toMatch(
      /^add \/work\/notes\.txt \(\+1 -0\)\npatch sha256:[a-f0-9]{64}$/u,
    );
    expect(await replyTo(asking)).toEqual({
      id: "server_1",
      result: { decision: "acceptForSession" },
    });
  });

  it("declines a patch Maia never saw without asking anyone", async () => {
    const asking = await askingConversation("ask-unseen-patch");
    const settled = await Effect.runPromise(
      Effect.scoped(
        openCodexConversation({
          activation: asking.activation,
          dependencies: asking.dependencies,
        }).pipe(
          Effect.flatMap((conversation) =>
            conversation.prompt({
              message: "do it",
              requestId: "codex.turn.unseen",
              turnId: "turn_unseen",
            }),
          ),
          Effect.flatMap((run) => run.settled),
        ),
      ),
    );
    expect(settled.responseText).toBe("final answer");
    expect(await replyTo(asking)).toEqual({
      id: "server_1",
      result: { decision: "decline" },
    });
    const listed = await Effect.runPromise(
      asking.approvals.list({ limit: 10, pendingOnly: false }),
    );
    expect(listed.items).toEqual([]);
  });

  it("answers a worker's question with a person's reply", async () => {
    const asking = await askingConversation("ask-question");
    const { approval } = await askedTurn(asking, (pending) =>
      asking.approvals.respond("actor_local_user", {
        answer: "SQLite",
        approvalId: pending.approvalId,
        commandId: "command_answer",
        decision: "answer",
        requestDigest: pending.requestDigest,
      }),
    );
    expect(approval).toMatchObject({
      kind: "question",
      options: [
        { label: "Postgres", optionId: "option_1" },
        { label: "SQLite", optionId: "option_2" },
      ],
      summary: "Database\nWhich one?",
    });
    expect(await replyTo(asking)).toEqual({
      id: "server_1",
      result: { answers: { db: { answers: ["SQLite"] } } },
    });
  });

  it("denies a pending request when its turn is interrupted", async () => {
    const asking = await askingConversation("ask-command");
    const { approval, settled } = await askedTurn(asking, () => Effect.void, {
      interrupt: true,
    });
    expect(settled).toBe("Failure");
    const shown = await Effect.runPromise(
      asking.approvals.show(approval.approvalId),
    );
    expect(shown.approval).toMatchObject({
      resolution: { actorId: "node" },
      status: "cancelled",
    });
  });

  it("denies a pending request when its Session stops", async () => {
    const stopped = await askingConversation("ask-command");
    const approvalId = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const conversation = yield* openCodexConversation({
            activation: stopped.activation,
            dependencies: stopped.dependencies,
          });
          yield* conversation.prompt({
            message: "do it",
            requestId: "codex.turn.stop",
            turnId: "turn_stop",
          });
          return (yield* pendingIn(stopped)).approvalId;
        }),
      ),
    );
    const shown = await Effect.runPromise(stopped.approvals.show(approvalId));
    expect(shown.approval).toMatchObject({
      resolution: { actorId: "node" },
      status: "cancelled",
    });
  });
});

describe("Codex worker MCP launch", () => {
  it("admits only Maia's server, with environment names and no secret in argv", async () => {
    const { dependencies, harness } = await setup("mcp-worker");
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const conversation = yield* openCodexConversation({
            activation: { ...activation(harness.root), access: "write" },
            dependencies,
          });
          const run = yield* conversation.prompt({
            message: "hi",
            requestId: "mcp.1",
            turnId: "turn_mcp",
          });
          yield* run.settled;
          expect(
            yield* Effect.raceFirst(
              conversation.failure,
              Effect.succeed("live"),
            ),
          ).toBe("live");
        }),
      ),
    );
    const launchText = await readFile(`${harness.log}.launches`, "utf8");
    const launches = launchText
      .trim()
      .split("\n")
      .map(
        (line) =>
          JSON.parse(line) as { argv: string[]; credential: null | string },
      );
    expect(launches[0]?.credential).toBeNull();
    expect(launches[0]?.argv.join(" ")).not.toContain(
      `mcp_servers.${WORKER_MCP_SERVER}=`,
    );
    const real = launches.at(-1);
    const config = real?.argv.find((argument) =>
      argument.startsWith(`mcp_servers.${WORKER_MCP_SERVER}=`),
    );
    expect(config).toContain(',"mcp","--worker"]');
    expect(config).toContain(
      'env_vars=["MAIA_SESSION_CREDENTIAL","MAIA_NODE_ORIGIN"]',
    );
    expect(config).toContain(
      `enabled_tools=${JSON.stringify(WORKER_MCP_TOOLS)}`,
    );
    expect(real?.argv.join(" ")).not.toContain("c".repeat(43));
  });
  it("refuses a reserved-name collision before starting a credentialed worker", async () => {
    const { dependencies, harness } = await setup("mcp-collision");
    const failure = await Effect.runPromise(
      Effect.scoped(
        openCodexConversation({
          activation: { ...activation(harness.root), access: "write" },
          dependencies,
        }).pipe(Effect.flip),
      ),
    );
    expect(failure.code).toBe("configuration_invalid");
    const launchText = await readFile(`${harness.log}.launches`, "utf8");
    const launches = launchText.trim().split("\n");
    expect(launches).toHaveLength(1);
  });
});
