import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { Connection, Turn } from "@maiaos/protocol";
import { Effect } from "effect";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { NodeRuntimeError } from "../../runtime/errors/index.js";
import { makeTestProcessResourceManager } from "../../runtime/process/resource/index.js";
import type {
  ConversationPromptRun,
  ExecutorSessionActivationInput,
} from "../conversation/index.js";

import {
  type CodexExecutorDependencies,
  openCodexConversation,
} from "./session.js";

// Emulates the subset of `codex app-server` Maia drives, logging what it sees.
const DRIVER_SOURCE = `
import { appendFileSync, writeFileSync } from "node:fs";
const [log, mode, ...argv] = process.argv.slice(2);
writeFileSync(log + ".launch", JSON.stringify({ argv, cwd: process.cwd(), env: { CODEX_HOME: process.env.CODEX_HOME ?? null, TMPDIR: process.env.TMPDIR ?? null, ...(process.env.MAIA_PORTS === undefined ? {} : { MAIA_PORTS: process.env.MAIA_PORTS }), ...(process.env.PORT === undefined ? {} : { PORT: process.env.PORT }) } }));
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
    const complete = () => {
      send({ method: "item/agentMessage/delta", params: { delta: "partial" } });
      send({ method: "item/completed", params: { item: { id: "item_1", text: "final answer", type: "agentMessage" } } });
      send({ method: "turn/completed", params: { threadId: "thread_01", turn: { id: "turn_native", status: "completed" } } });
    };
    if (message.id === "server_1") {
      complete();
    } else if (message.method === "initialize") {
      const version = mode === "old" ? "0.147.0" : "0.153.4";
      send({ id: message.id, result: { codexHome: "/private/codex", platformFamily: "unix", platformOs: "macos", userAgent: "maia_node/" + version + " (test)" } });
    } else if (message.method === "account/read") {
      send({ id: message.id, result: mode === "signed-out" ? { account: null, requiresOpenaiAuth: true } : { account: { type: "chatgpt", planType: "pro" }, requiresOpenaiAuth: true } });
    } else if (message.method === "mcpServerStatus/list") {
      send({ id: message.id, result: { data: mode.startsWith("mcp") ? [{ name: "railway" }, { name: "odd.name" }] : [], nextCursor: null } });
    } else if (message.method === "thread/start" || message.method === "thread/resume") {
      send({ id: message.id, result: { thread: { id: message.params.threadId ?? "thread_01" } } });
      if (mode === "mcp-leak") send({ method: "mcpServer/startupStatus/updated", params: { name: "railway", status: "starting" } });
    } else if (message.method === "turn/start") {
      send({ id: message.id, result: { turn: { id: "turn_native", status: "inProgress" } } });
      if (mode === "approval") send({ id: "server_1", method: "item/commandExecution/requestApproval", params: {} });
      if (mode === "limit") {
        send({ method: "error", params: { error: { codexErrorInfo: "usageLimitExceeded", message: "limit" }, threadId: "thread_01", turnId: "turn_native", willRetry: false } });
        send({ method: "turn/completed", params: { threadId: "thread_01", turn: { id: "turn_native", status: "failed" } } });
      } else if (mode !== "interrupt" && mode !== "approval") {
        complete();
      }
    } else if (message.method === "turn/interrupt") {
      send({ id: message.id, result: {} });
      send({ method: "turn/completed", params: { threadId: "thread_01", turn: { id: "turn_native", status: "interrupted" } } });
    } else if (message.method === "account/rateLimits/read") {
      send({ id: message.id, result: { rateLimits: { primary: { resetsAt: 1791046697, usedPercent: 100, windowDurationMins: 10080 }, secondary: null } } });
    }
  }
});
`;

let directory = "";
let driverPath = "";

beforeAll(async () => {
  directory = await realpath(
    await mkdtemp(join(tmpdir(), "maia-codex-session-")),
  );
  driverPath = join(directory, "driver.mjs");
  await writeFile(driverPath, DRIVER_SOURCE, { encoding: "utf8", mode: 0o600 });
});

afterAll(async () => {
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

describe("Codex app-server Session conversation", () => {
  it("launches the account's app-server and settles a turn with the final message", async () => {
    const { harness, value } = await withConversation("happy", (conversation) =>
      conversation
        .prompt({ message: "summarize", requestId: "codex.turn.1" })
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
        .prompt({ message: "work", requestId: "codex.turn.2" })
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

  it("interrupts the native turn and declines vendor approval requests", async () => {
    const interrupted = await withConversation("interrupt", (conversation) =>
      conversation
        .prompt({ message: "long work", requestId: "codex.turn.3" })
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
        .prompt({ message: "try something", requestId: "codex.turn.4" })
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
