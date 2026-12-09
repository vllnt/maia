import assert from "node:assert/strict";
import test from "node:test";

import { MaiaClientError } from "@maiaos/sdk";
import type { DiscoveredNodeApiEffectConnection } from "@maiaos/sdk/node/effect";
import { Effect } from "effect";

import type { CliIo } from "../index.js";
import { makeTestCli } from "../testing/cli.js";
import {
  absentNodeConnector,
  NO_REMOTE_NODES,
  type ScriptedAnswer,
  scriptedConnection,
  scriptedConnector,
  scriptedDependencies,
  scriptedTransport,
} from "../testing/scripted-node.js";

const createdAt = "2026-08-10T08:00:00.000Z";
const session = {
  containment: "none",
  createdAt,
  executor: { connectionId: "connection_01", kind: "claude-code" },
  id: "session_host",
  projectId: "project_01",
  revision: "1",
  schemaVersion: 4,
  state: "idle",
  updatedAt: createdAt,
  workspaceId: "workspace_01",
  workspaceRevision: "2",
} as const;
const receipt = {
  actorId: "actor_local_user",
  aggregateRevision: "1",
  commandId: "command_host",
  createdAt,
  eventCursor: "8",
  method: "session.create",
  receiptId: "receipt_01",
  schemaVersion: 1,
  state: "succeeded",
  target: { id: session.id, type: "session" },
  updatedAt: createdAt,
} as const;

const makeIo = (stdin?: string) => {
  const stderr: string[] = [];
  const stdout: string[] = [];
  const io: CliIo = {
    stderr: (text) => stderr.push(text),
    ...(stdin === undefined ? {} : { stdin: () => Effect.succeed(stdin) }),
    stdout: (text) => stdout.push(text),
  };
  return { io, stderr, stdout };
};

const createdAnswer: ScriptedAnswer = {
  ok: true,
  result: { delivery: "new", method: "session.create", receipt, session },
};

void test("session usage-limit sets the requested schedule and session show presents it", async () => {
  const method = "session.usage-limit.set";
  const usageLimit = {
    replayable: true,
    resetAt: "2026-08-10T14:00:00.000Z",
    snoozed: true,
    turnId: "turn_limited",
  };
  const requests: unknown[] = [];
  const cli = makeTestCli(
    scriptedDependencies(
      scriptedConnector(
        scriptedConnection(
          scriptedTransport(
            (request) => ({
              ok: true,
              result:
                typeof request === "object" &&
                request !== null &&
                "method" in request &&
                request.method === method
                  ? {
                      delivery: "new",
                      method,
                      receipt: { ...receipt, aggregateRevision: "2", method },
                      session: { id: session.id, revision: "2", usageLimit },
                    }
                  : {
                      method: "session.show",
                      session: { ...session, revision: "2", usageLimit },
                    },
            }),
            requests,
          ),
        ),
      ),
      NO_REMOTE_NODES,
    ),
  );
  const update = makeIo();
  assert.equal(
    await cli(
      [
        "session",
        "usage-limit",
        "set",
        session.id,
        "snooze",
        "--expected-revision",
        "1",
        "--command-id",
        receipt.commandId,
      ],
      "0.0.0",
      update.io,
    ),
    0,
    update.stderr.join(""),
  );
  assert.deepEqual(requests[0], {
    method,
    parameters: {
      action: "snooze",
      commandId: receipt.commandId,
      expectedRevision: "1",
      sessionId: session.id,
    },
  });
  await Promise.all(
    [false, true].map(async (json) => {
      const show = makeIo();
      assert.equal(
        await cli(
          [...(json ? ["--json"] : []), "session", "show", session.id],
          "0.0.0",
          show.io,
        ),
        0,
        show.stderr.join(""),
      );
      const output = show.stdout.join("");
      if (json)
        assert.deepEqual(
          JSON.parse(output).result.result.session.usageLimit,
          usageLimit,
        );
      else {
        assert.match(output, /Usage limit reached/u);
        assert.ok(output.includes(usageLimit.resetAt));
      }
    }),
  );
});

/** `session create` against a Node that answers every request with `answer`. */
const runCreate = async (
  extra: readonly string[],
  json = true,
  answer: ScriptedAnswer = createdAnswer,
) => {
  const requests: unknown[] = [];
  const cli = makeTestCli(
    scriptedDependencies(
      scriptedConnector(
        scriptedConnection(scriptedTransport(() => answer, requests)),
      ),
      NO_REMOTE_NODES,
    ),
  );
  const { io, stderr, stdout } = makeIo();
  const code = await cli(
    [
      ...(json ? ["--json"] : []),
      "session",
      "create",
      "--workspace",
      session.workspaceId,
      "--command-id",
      receipt.commandId,
      ...extra,
    ],
    "0.0.0",
    io,
  );
  return { code, requests, stderr: stderr.join(""), stdout: stdout.join("") };
};

void test("session create --host-authority sends the opt-in and the permission mode, and prints containment none", async () => {
  const created = await runCreate([
    "--harness",
    "claude-code",
    "--host-authority",
    "--permission",
    "acceptEdits",
    "--cwd",
    "/work/repo",
  ]);
  assert.equal(created.code, 0);
  assert.deepEqual(created.requests, [
    {
      method: "session.create",
      parameters: {
        commandId: receipt.commandId,
        cwd: "/work/repo",
        executor: "claude-code",
        expectedRevision: "0",
        hostAuthority: true,
        permission: "acceptEdits",
        workspaceId: session.workspaceId,
      },
    },
  ]);
  assert.match(created.stdout, /"containment": ?"none"/u);
  const text = await runCreate(
    ["--harness", "claude-code", "--host-authority"],
    false,
  );
  assert.equal(text.code, 0);
  assert.match(text.stdout, /containment:\s+none/u);
});

void test("session create stays sandboxed without the flag and sends neither field", async () => {
  const created = await runCreate(["--harness", "claude-code"]);
  assert.equal(created.code, 0);
  assert.deepEqual(created.requests, [
    {
      method: "session.create",
      parameters: {
        commandId: receipt.commandId,
        executor: "claude-code",
        expectedRevision: "0",
        workspaceId: session.workspaceId,
      },
    },
  ]);
});

void test("session create --wake-on-child-settle sends the parent-wake opt-in", async () => {
  const created = await runCreate([
    "--harness",
    "claude-code",
    "--role",
    "orchestrator",
    "--wake-on-child-settle",
  ]);
  assert.equal(created.code, 0);
  assert.deepEqual(created.requests, [
    {
      method: "session.create",
      parameters: {
        commandId: receipt.commandId,
        executor: "claude-code",
        expectedRevision: "0",
        role: "orchestrator",
        wakeOnChildSettle: true,
        workspaceId: session.workspaceId,
      },
    },
  ]);
  const refused = await runCreate([
    "--harness",
    "claude-code",
    "--wake-on-child-settle=yes",
  ]);
  assert.equal(refused.code, 64);
  assert.deepEqual(refused.requests, []);
});

void test("session create sends no role and no wake by default, so the Node picks them, and --no-wake-on-child-settle turns the wake off (D-480)", async () => {
  const plain = await runCreate(["--harness", "claude-code"]);
  assert.equal(plain.code, 0);
  assert.deepEqual(plain.requests, [
    {
      method: "session.create",
      parameters: {
        commandId: receipt.commandId,
        executor: "claude-code",
        expectedRevision: "0",
        workspaceId: session.workspaceId,
      },
    },
  ]);
  const quiet = await runCreate([
    "--harness",
    "claude-code",
    "--no-wake-on-child-settle",
  ]);
  assert.equal(quiet.code, 0);
  assert.deepEqual(quiet.requests, [
    {
      method: "session.create",
      parameters: {
        commandId: receipt.commandId,
        executor: "claude-code",
        expectedRevision: "0",
        wakeOnChildSettle: false,
        workspaceId: session.workspaceId,
      },
    },
  ]);
  const both = await runCreate([
    "--harness",
    "claude-code",
    "--wake-on-child-settle",
    "--no-wake-on-child-settle",
  ]);
  assert.equal(both.code, 64);
  assert.deepEqual(both.requests, []);
});

void test("session create sends the tool groups and MCP servers it names, comma-separated, and refuses an unknown group before the Node", async () => {
  const chosen = await runCreate([
    "--harness",
    "codex-cli",
    "--tools",
    "board,mailbox",
    "--mcp",
    "echo",
  ]);
  assert.equal(chosen.code, 0);
  assert.deepEqual(chosen.requests, [
    {
      method: "session.create",
      parameters: {
        commandId: receipt.commandId,
        executor: "codex-cli",
        expectedRevision: "0",
        mcpServers: ["echo"],
        tools: ["board", "mailbox"],
        workspaceId: session.workspaceId,
      },
    },
  ]);
  const unknown = await runCreate(["--harness", "codex-cli", "--tools", "all"]);
  assert.notEqual(unknown.code, 0);
  assert.deepEqual(unknown.requests, []);
});

void test("session create refuses unsafe host-authority combinations before the Node", async () => {
  const refusals = [
    ["--harness", "claude-code", "--permission", "plan"],
    ["--harness", "claude-code", "--host-authority", "--base", "main"],
    ["--host-authority"],
    ["--harness", "codex-cli", "--host-authority", "--permission", "plan"],
  ];
  await Promise.all(
    refusals.map(async (extra) => {
      const refused = await runCreate(extra);
      assert.equal(refused.code, 64, extra.join(" "));
      assert.deepEqual(refused.requests, [], extra.join(" "));
    }),
  );
});

/** What a Node answers a new Session while the host's available memory is under its refuse threshold (MEM). */
const memoryError = {
  code: "saturated",
  message:
    "Host memory headroom refused: measured 8 % available; required >= 10 % available (node.min_memory_available_percent).",
  retryable: true,
};
const memoryRefusal: ScriptedAnswer = { error: memoryError, ok: false };

void test("a new Session refused for low host memory names the threshold setting, in JSON and in text, and exits 75", async () => {
  const create = ["--harness", "claude-code"];
  const json = await runCreate(create, true, memoryRefusal);
  assert.equal(json.code, 75);
  assert.equal(json.stdout, "");
  assert.deepEqual(JSON.parse(json.stderr), { error: memoryError, ok: false });
  const text = await runCreate(create, false, memoryRefusal);
  assert.equal(text.code, 75);
  assert.equal(text.stdout, "");
  assert.match(text.stderr, /node\.min_memory_available_percent/u);
  assert.match(text.stderr, /required >= 10 % available/u);
  // The Node refused it: the CLI sent the request and made no decision of its own.
  assert.equal(json.requests.length, 1);
});

void test("session list prints a containment column", async () => {
  const out: string[] = [];
  const dependencies = scriptedDependencies(absentNodeConnector, {
    ...NO_REMOTE_NODES,
    listSessions: () =>
      Effect.succeed({
        ok: true as const,
        value: {
          attention: [],
          items: [
            session,
            { ...session, containment: undefined, id: "session_box" },
          ],
          method: "session.list" as const,
        },
      }),
  });
  const io: CliIo = {
    stderr: (text) => out.push(text),
    stdout: (text) => out.push(text),
  };
  const code = await makeTestCli(dependencies)(
    ["session", "list", "--all"],
    "0.0.0",
    io,
  );
  assert.equal(code, 0);
  const lines = out.join("").split("\n");
  assert.match(lines[0] ?? "", /CONTAINMENT/u);
  assert.match(lines[1] ?? "", /session_host\s.*\snone\s/u);
  assert.match(lines[2] ?? "", /session_box\s.*\s-\s/u);
});

const MEMORY_SETTING = "node.min_memory_available_percent";

/** What the Node answers a new Session or turn with once memory is below the refuse threshold. */
const MEMORY_REFUSAL = `Host memory headroom refused: measured 8 % available; required >= 10 % available (${MEMORY_SETTING}).`;
const memoryRefusedAnswer: ScriptedAnswer = {
  error: { code: "saturated", message: MEMORY_REFUSAL, retryable: true },
  ok: false,
};

/** The CLI, the local-node client and the SDK over a Node that refuses every request for memory. */
const runMemoryRefused = async (argv: readonly string[]) => {
  const requests: unknown[] = [];
  const { io, stderr, stdout } = makeIo("Inspect the repository.");
  const code = await makeTestCli(
    scriptedDependencies(
      scriptedConnector(
        scriptedConnection(
          scriptedTransport(() => memoryRefusedAnswer, requests),
        ),
      ),
      NO_REMOTE_NODES,
    ),
  )(argv, "0.0.0", io);
  return {
    code,
    methods: requests.map((payload): unknown =>
      typeof payload === "object" && payload !== null
        ? Reflect.get(payload, "method")
        : undefined,
    ),
    stderr: stderr.join(""),
    stdout: stdout.join(""),
  };
};

(
  [
    {
      argv: ["session", "start", "session_01", "--expected-revision", "1"],
      method: "session.start",
      name: "a new Session",
    },
    {
      argv: [
        "session",
        "turn",
        "send",
        "--session",
        "session_01",
        "--expected-revision",
        "6",
        "--prompt-stdin",
      ],
      method: "turn.send",
      name: "a new turn",
    },
  ] as const
).forEach(({ argv, method, name }) => {
  void test(`${name} refused for memory names the setting and exits 75, once`, async () => {
    const result = await runMemoryRefused(argv);
    assert.equal(result.code, 75);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, `maia: ${MEMORY_REFUSAL}\n`);
    assert.deepEqual(result.methods, [method]);
  });

  void test(`${name} refused for memory carries the setting in --json`, async () => {
    const result = await runMemoryRefused(["--json", ...argv]);
    assert.equal(result.code, 75);
    assert.deepEqual(JSON.parse(result.stderr), {
      error: { code: "saturated", message: MEMORY_REFUSAL, retryable: true },
      ok: false,
    });
  });
});

type ScriptedRequest = {
  readonly method: string;
  readonly parameters: Readonly<Record<string, unknown>>;
};

const piSession = {
  createdAt,
  executor: { connectionId: "connection_pi", kind: "pi" },
  id: "session_pi",
  projectId: "project_01",
  revision: "1",
  schemaVersion: 4,
  state: "idle",
  updatedAt: createdAt,
  workspaceId: "workspace_01",
  workspaceRevision: "2",
} as const;

const piReceipt = (
  { method, parameters }: ScriptedRequest,
  target: { readonly id: string; readonly type: string },
) => ({ ...receipt, commandId: parameters.commandId, method, target });

/** A Node whose `pi` executor takes a new Session, starts it and queues its first turn. */
const piNode = (request: ScriptedRequest): ScriptedAnswer => {
  const started = { ...piSession, revision: "2", state: "starting" } as const;
  const running = { ...started, state: "running" } as const;
  const turn = { id: "turn_pi", type: "turn" };
  const answers: Readonly<Record<string, unknown>> = {
    "session.create": {
      delivery: "new",
      method: request.method,
      receipt: piReceipt(request, { id: piSession.id, type: "session" }),
      session: piSession,
    },
    "session.show": { method: request.method, session: running },
    "session.start": {
      delivery: "new",
      method: request.method,
      receipt: piReceipt(request, { id: piSession.id, type: "session" }),
      session: started,
    },
    "turn.send": {
      delivery: "new",
      method: request.method,
      receipt: piReceipt(request, turn),
      turn: {
        createdAt,
        id: turn.id,
        input: request.parameters.input,
        revision: "1",
        schemaVersion: 1,
        sessionId: piSession.id,
        sessionRevision: "3",
        state: "queued",
        updatedAt: createdAt,
      },
    },
  };
  const result = answers[request.method];
  return result === undefined
    ? {
        error: {
          code: "command_not_implemented",
          message: request.method,
          retryable: false,
        },
        ok: false,
      }
    : { ok: true, result };
};

void test("session create --harness pi creates a pi Session and runs its first turn", async () => {
  const requests: ScriptedRequest[] = [];
  const cli = makeTestCli(
    scriptedDependencies(
      scriptedConnector(
        scriptedConnection(
          scriptedTransport(
            (payload) => piNode(payload as ScriptedRequest),
            requests,
          ),
        ),
      ),
      NO_REMOTE_NODES,
    ),
  );
  const { io, stderr, stdout } = makeIo();
  const code = await cli(
    [
      "--json",
      "session",
      "create",
      "--workspace",
      "workspace_01",
      "--harness",
      "pi",
      "--text",
      "Summarize the README.",
    ],
    "0.0.0",
    io,
  );
  assert.equal(code, 0, stderr.join(""));
  assert.deepEqual(
    requests.map(({ method }) => method),
    ["session.create", "session.start", "session.show", "turn.send"],
  );
  assert.equal(requests[0]?.parameters.executor, "pi");
  assert.deepEqual(requests[3]?.parameters.input, {
    text: "Summarize the README.",
    type: "text",
  });
  const [item] = (
    JSON.parse(stdout.join("")) as {
      readonly result: {
        readonly result: {
          readonly items: readonly Readonly<Record<string, unknown>>[];
        };
      };
    }
  ).result.result.items;
  assert.equal(item?.sessionId, piSession.id);
  assert.equal(item?.stage, "sent");
  assert.equal(item?.turnId, "turn_pi");
});

/** What a Node answers a new Session when no account of its kind can take it. */
const ACCOUNTS_REFUSAL =
  "Every claude-code account is disabled or signed out: sign one in with 'maia login claude --name <name>'.";
const accountsRefused: ScriptedAnswer = {
  error: {
    code: "configuration_invalid",
    message: ACCOUNTS_REFUSAL,
    retryable: false,
  },
  ok: false,
};

/**
 * The CLI over a Node that shows `session`, answers a method of `answered`
 * as it says and refuses every other request with `refusal`.
 */
const runRefused = async (
  argv: readonly string[],
  refusal: ScriptedAnswer,
  answered: Readonly<Record<string, ScriptedAnswer>> = {},
) => {
  const { io, stderr, stdout } = makeIo("Inspect the repository.");
  const code = await makeTestCli(
    scriptedDependencies(
      scriptedConnector(
        scriptedConnection(
          scriptedTransport((payload) => {
            const { method } = payload as ScriptedRequest;
            if (method === "session.show")
              return { ok: true, result: { method, session } };
            return answered[method] ?? refusal;
          }),
        ),
      ),
      NO_REMOTE_NODES,
    ),
  )(argv, "0.0.0", io);
  return { code, out: stdout.join("") + stderr.join("") };
};

const CREATE = [
  "session",
  "create",
  "--workspace",
  session.workspaceId,
  "--harness",
  "claude-code",
];

void test("a refused session create or start names the Node's reason, in JSON and in text (SELF-FU1)", async () => {
  const created = { "session.create": createdAnswer };
  const cases = [
    [CREATE, {}],
    [[...CREATE, "--text", "Inspect the repository."], {}],
    [[...CREATE, "--prompt-stdin"], {}],
    // The Node refuses the batch's start step after its create committed.
    [[...CREATE, "--prompt-stdin"], created],
    [["session", "start", session.id], {}],
  ] as const;
  const runs = await Promise.all(
    cases
      .flatMap(([argv, answered]) => [
        { answered, line: ["--json", ...argv] },
        { answered, line: [...argv] },
      ])
      .map(async ({ answered, line }) => ({
        line: line.join(" "),
        ...(await runRefused(line, accountsRefused, answered)),
      })),
  );
  assert.deepEqual(
    runs.filter(({ code }) => code === 0).map(({ line }) => line),
    [],
  );
  assert.deepEqual(
    runs
      .filter(({ out }) => !out.includes(ACCOUNTS_REFUSAL))
      .map(({ line, out }) => `${line} -> ${out}`),
    [],
  );
});

/** Words the SDK's bridge wrote, not the Node: the SDK marks such an answer `synthetic`. */
const BRIDGE_WORDS = "The bridge could not serve the Session stream.";

/** The CLI over a Node connection whose `session.create` fails with an answer the bridge built. */
const runBridgeRefused = async (argv: readonly string[]) => {
  const scripted = scriptedConnection(scriptedTransport(() => accountsRefused));
  const built = new MaiaClientError("remote_error", BRIDGE_WORDS, {
    remoteError: {
      code: "role_denied",
      message: BRIDGE_WORDS,
      retryable: false,
    },
    synthetic: true,
  });
  const connection: DiscoveredNodeApiEffectConnection = {
    client: { ...scripted.client, createSession: () => Effect.fail(built) },
    get descriptor(): never {
      throw new Error("Unexpected descriptor access.");
    },
    status: scripted.status,
  };
  const { io, stderr, stdout } = makeIo("Inspect the repository.");
  const code = await makeTestCli(
    scriptedDependencies(scriptedConnector(connection), NO_REMOTE_NODES),
  )(argv, "0.0.0", io);
  return { code, out: stdout.join("") + stderr.join("") };
};

void test("an answer the SDK's bridge built is never printed as the Node's words; its code stays (SELF-FU1b)", async () => {
  const cases = [
    { argv: CREATE, says: "the Node sent no message of its own" },
    {
      argv: [...CREATE, "--text", "Inspect the repository."],
      says: "session.create",
    },
  ];
  const runs = await Promise.all(
    cases.flatMap(({ argv, says }) =>
      [["--json", ...argv], argv].map(async (line) => ({
        line: line.join(" "),
        says,
        ...(await runBridgeRefused(line)),
      })),
    ),
  );
  assert.deepEqual(
    runs
      .filter(
        ({ code, out, says }) =>
          code === 0 ||
          out.includes(BRIDGE_WORDS) ||
          !out.includes("role_denied") ||
          !out.includes(says),
      )
      .map(({ line, out }) => `${line} -> ${out}`),
    [],
  );
});

const lifecycleResult = <
  TMethod extends "session.resume" | "session.start" | "session.stop",
>(
  method: TMethod,
) => ({
  delivery: "new" as const,
  method,
  receipt: {
    actorId: "actor_local_user",
    aggregateRevision: "8",
    commandId: "command_lifecycle",
    createdAt: "2026-09-30T08:00:00.000Z",
    eventCursor: "40",
    method,
    receiptId: "receipt_lifecycle",
    schemaVersion: 1 as const,
    state: "succeeded" as const,
    target: { id: "session_a", type: "session" },
    updatedAt: "2026-09-30T08:00:00.000Z",
  },
  session: {
    createdAt: "2026-09-30T07:00:00.000Z",
    id: "session_a",
    projectId: "project_a",
    revision: "8",
    schemaVersion: 4 as const,
    state: (
      {
        "session.resume": "recovering",
        "session.start": "starting",
        "session.stop": "stopped",
      } as const
    )[method],
    updatedAt: "2026-09-30T08:00:00.000Z",
    workspaceId: "workspace_a",
    workspaceRevision: "1",
  },
});

/** The reason a Node records once it stops retrying a recovery. */
const EXHAUSTED = {
  code: "recovery_exhausted",
  message:
    "Resuming stopped after 4 tries; the last failed with executor_unavailable. Run: maia session resume session_a",
} as const;

/**
 * Runs a stop or resume whose wait finds the Session `awaited`, `exhausted`
 * being recovering with the reason the Node records after its last try; a
 * `refused` resume is the Node's conflict.
 */
const runLifecycle = async (
  argv: readonly string[],
  awaited:
    | "exhausted"
    | "failed"
    | "recovering"
    | "refused"
    | "running"
    | "stopped" = "running",
) => {
  const calls: (readonly [string, unknown])[] = [];
  const output: string[] = [];
  const dependencies = scriptedDependencies(absentNodeConnector, {
    ...NO_REMOTE_NODES,
    awaitSessionRunning: (input) =>
      Effect.sync(() => {
        calls.push(["wait", input]);
        const { session: resumed } = lifecycleResult("session.resume");
        return {
          ok: true as const,
          value:
            awaited === "exhausted"
              ? { ...resumed, recovery: EXHAUSTED, revision: "9" }
              : {
                  ...resumed,
                  revision: "9",
                  state: awaited === "refused" ? "running" : awaited,
                },
        };
      }),
    resumeSession: (input) =>
      Effect.sync(() => {
        calls.push(["resume", input]);
        return awaited === "refused"
          ? {
              error: {
                code: "storage_conflict",
                message: "The session revision changed before the resume.",
                retryable: true,
              },
              ok: false as const,
            }
          : { ok: true as const, value: lifecycleResult("session.resume") };
      }),
    startSession: (input) =>
      Effect.sync(() => {
        calls.push(["start", input]);
        return {
          ok: true as const,
          value: lifecycleResult("session.start"),
        };
      }),
    stopSession: (input) =>
      Effect.sync(() => {
        calls.push(["stop", input]);
        return {
          ok: true as const,
          value: lifecycleResult("session.stop"),
        };
      }),
  });
  const io: CliIo = {
    stderr: (text) => output.push(text),
    stdout: (text) => output.push(text),
  };
  const code = await makeTestCli(dependencies)(argv, "0.0.0", io);
  return { calls, code, output: output.join("") };
};

void test("session stop and resume send the exact compare-and-set input", async () => {
  const stopped = await runLifecycle([
    "session",
    "stop",
    "session_a",
    "--expected-revision",
    "7",
    "--command-id",
    "command_stop",
  ]);
  const resumed = await runLifecycle([
    "--json",
    "session",
    "resume",
    "session_a",
    "--expected-revision",
    "8",
    "--no-wait",
  ]);
  assert.equal(stopped.code, 0);
  assert.deepEqual(stopped.calls, [
    [
      "stop",
      {
        commandId: "command_stop",
        expectedRevision: "7",
        sessionId: "session_a",
      },
    ],
  ]);
  assert.equal(
    stopped.output,
    "session:  session_a\nstate:    stopped\nrevision: 8\n",
  );
  assert.equal(resumed.code, 0);
  assert.deepEqual(resumed.calls, [
    ["resume", { expectedRevision: "8", sessionId: "session_a" }],
  ]);
  assert.deepEqual(JSON.parse(resumed.output).result, {
    command: "session.resume",
    result: {
      delivery: "new",
      receipt: lifecycleResult("session.resume").receipt,
      revision: "8",
      sessionId: "session_a",
      state: "recovering",
    },
  });
});

void test("session resume returns once the Session runs, with start --wait's deadline and exit codes", async () => {
  const resume = ["--json", "session", "resume", "session_a"] as const;
  const running = await runLifecycle([...resume, "--expected-revision", "8"]);
  assert.equal(running.code, 0);
  assert.deepEqual(running.calls, [
    ["resume", { expectedRevision: "8", sessionId: "session_a" }],
    ["wait", { deadlineMilliseconds: 120_000, sessionId: "session_a" }],
  ]);
  assert.deepEqual(JSON.parse(running.output).result, {
    command: "session.resume",
    result: {
      delivery: "new",
      receipt: lifecycleResult("session.resume").receipt,
      revision: "9",
      sessionId: "session_a",
      state: "running",
    },
  });
  const at = [...resume, "--expected-revision", "8"];
  const [timed, failed, stopped, recovering, refused] = await Promise.all([
    runLifecycle([...at, "--timeout", "5s"]),
    runLifecycle(at, "failed"),
    runLifecycle(at, "stopped"),
    runLifecycle(at, "recovering"),
    runLifecycle(at, "refused"),
  ]);
  assert.deepEqual(timed.calls[1], [
    "wait",
    { deadlineMilliseconds: 5000, sessionId: "session_a" },
  ]);
  assert.deepEqual([failed.code, stopped.code, recovering.code], [70, 70, 74]);
  assert.notEqual(refused.code, 0);
  assert.deepEqual(
    refused.calls.map(([call]) => call),
    ["resume"],
  );
});

void test("session resume ends with exit 70 and the Node's reason once the Node stops retrying", async () => {
  const exhausted = await runLifecycle(
    ["--json", "session", "resume", "session_a", "--expected-revision", "8"],
    "exhausted",
  );
  assert.equal(exhausted.code, 70);
  const { result } = JSON.parse(exhausted.output).result;
  assert.deepEqual([result.state, result.recovery], ["recovering", EXHAUSTED]);
  const human = await runLifecycle([
    "session",
    "resume",
    "session_a",
    "--expected-revision",
    "8",
  ]);
  assert.equal(human.code, 0);
  assert.equal(
    human.output,
    "session:  session_a\nstate:    running\nrevision: 9\n",
  );
});

void test("session resume refuses a --timeout outside 1 second to 1 hour before it sends anything", async () => {
  const runs = await Promise.all(
    ["0s", "2h"].map((timeout) =>
      runLifecycle([
        "session",
        "resume",
        "session_a",
        "--expected-revision",
        "8",
        "--timeout",
        timeout,
      ]),
    ),
  );
  assert.deepEqual(
    runs.map(({ calls, code }) => [code, calls.length]),
    [
      [64, 0],
      [64, 0],
    ],
  );
});

void test("session resume refuses --timeout with --no-wait before it sends anything", async () => {
  const refused = await runLifecycle([
    "session",
    "resume",
    "session_a",
    "--expected-revision",
    "8",
    "--no-wait",
    "--timeout",
    "5s",
  ]);
  assert.deepEqual([refused.code, refused.calls], [64, []]);
  assert.match(refused.output, /'--timeout' conflicts with '--no-wait'/u);
});

void test("session stop and resume require a Session and its revision", async () => {
  const results = await Promise.all([
    runLifecycle(["session", "stop", "session_a"]),
    runLifecycle(["session", "resume", "--expected-revision", "3"]),
  ]);
  assert.deepEqual(
    results.map((result) => [result.code, result.calls.length]),
    [
      [64, 0],
      [64, 0],
    ],
  );
});

void test("session start waits for the Session to run as resume does; --wait changes nothing and --no-wait returns at once", async () => {
  const start = ["--json", "session", "start", "session_a"];
  const at = [...start, "--expected-revision", "8"];
  const [waited, flagged, returned] = await Promise.all([
    runLifecycle(at),
    runLifecycle([...at, "--wait"]),
    runLifecycle([...at, "--no-wait"]),
  ]);
  const sent = ["start", { expectedRevision: "8", sessionId: "session_a" }];
  const wait = [
    "wait",
    { deadlineMilliseconds: 120_000, sessionId: "session_a" },
  ];
  assert.deepEqual(
    [waited.calls, flagged.calls, returned.calls],
    [[sent, wait], [sent, wait], [sent]],
  );
  assert.deepEqual(
    [waited, returned].map(({ code, output }) => {
      const printed = JSON.parse(output) as {
        readonly result: { readonly result: { readonly state: string } };
      };
      return [code, printed.result.result.state];
    }),
    [
      [0, "running"],
      [0, "starting"],
    ],
  );
  const [failed, starting] = await Promise.all([
    runLifecycle(at, "failed"),
    runLifecycle(at, "recovering"),
  ]);
  assert.deepEqual([failed.code, starting.code], [70, 74]);
});

void test("session start takes --timeout without --wait, and names how to wait for a Session it left starting", async () => {
  const at = ["session", "start", "session_a", "--expected-revision", "8"];
  const [timed, returned, resumeWait] = await Promise.all([
    runLifecycle([...at, "--timeout", "5s"]),
    runLifecycle([...at, "--no-wait"]),
    runLifecycle([
      "session",
      "resume",
      "session_a",
      "--expected-revision",
      "8",
      "--wait",
    ]),
  ]);
  assert.deepEqual(timed.calls[1], [
    "wait",
    { deadlineMilliseconds: 5000, sessionId: "session_a" },
  ]);
  assert.equal(
    returned.output,
    "session:  session_a\nstate:    starting\nrevision: 8\nnext: maia session wait session_a --until running returns once it runs\n",
  );
  assert.deepEqual([resumeWait.code, resumeWait.calls], [64, []]);
});

void test("session start refuses --no-wait with --wait or --timeout before it sends anything", async () => {
  const runs = await Promise.all(
    [["--wait"], ["--timeout", "5s"]].map((extra) =>
      runLifecycle([
        "session",
        "start",
        "session_a",
        "--expected-revision",
        "8",
        "--no-wait",
        ...extra,
      ]),
    ),
  );
  assert.deepEqual(
    runs.map(({ calls, code }) => [code, calls.length]),
    [
      [64, 0],
      [64, 0],
    ],
  );
  assert.match(runs[0]?.output ?? "", /'--wait' conflicts with '--no-wait'/u);
  assert.match(
    runs[1]?.output ?? "",
    /'--timeout' conflicts with '--no-wait'/u,
  );
});
