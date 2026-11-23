import assert from "node:assert/strict";
import test from "node:test";

import { Effect } from "effect";

import type { CliIo } from "../index.js";
import { makeTestCli } from "../testing/cli.js";
import {
  absentNodeConnector,
  answeringTransport,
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

const runCreate = async (extra: readonly string[], json = true) => {
  const requests: unknown[] = [];
  const cli = makeTestCli(
    scriptedDependencies(
      scriptedConnector(
        scriptedConnection(
          answeringTransport(
            { delivery: "new", method: "session.create", receipt, session },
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
const memoryRefusal: ScriptedAnswer = {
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
        scriptedConnection(scriptedTransport(() => memoryRefusal, requests)),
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
