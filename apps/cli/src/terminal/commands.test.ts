import assert from "node:assert/strict";
import test from "node:test";

import {
  MAX_TERMINAL_COLUMNS,
  MAX_TERMINAL_CONTROLLER_LEASE_MS,
  MAX_TERMINAL_INPUT_SEQUENCE,
  MAX_TERMINAL_ROWS,
} from "@maiaos/sdk";
import * as Effect from "effect/Effect";

import type { CliDependencies, CliIo } from "../index.js";
import { makeTestCli, unexpected } from "../testing/cli.js";

const makeDependencies = (
  overrides: Partial<CliDependencies> = {},
): CliDependencies => ({
  acknowledgeRunDelivery: unexpected,
  acquireTerminalController: unexpected,
  attachWorkspaceRepository: unexpected,
  cancelRunQuestion: unexpected,
  checkRunInbox: unexpected,
  closeTerminal: unexpected,
  createRun: unexpected,
  createSession: unexpected,
  createTerminal: unexpected,
  getReceipt: unexpected,
  interruptTurn: unexpected,
  listProjectContext: unexpected,
  listProjects: unexpected,
  listReceipts: unexpected,
  listRuns: unexpected,
  listSessionEvents: unexpected,
  listSessions: unexpected,
  listTasks: unexpected,
  listTerminalEvents: unexpected,
  listTerminals: unexpected,
  listWorkspaces: unexpected,
  openRunQuestion: unexpected,
  readStatus: unexpected,
  readTerminal: unexpected,
  recordProjectContext: unexpected,
  registerProject: unexpected,
  releaseTerminalController: unexpected,
  replyRunQuestion: unexpected,
  requestTerminalController: unexpected,
  resizeTerminal: unexpected,
  sendTurn: unexpected,
  settleRunDispatchTerminal: unexpected,
  showCurrentContext: unexpected,
  showDispatch: unexpected,
  showProject: unexpected,
  showProjectContext: unexpected,
  showRun: unexpected,
  showSession: unexpected,
  showTask: unexpected,
  showTerminal: unexpected,
  showTerminalControllerRequest: unexpected,
  showTurn: unexpected,
  showWorkspace: unexpected,
  signalTerminal: unexpected,
  startSession: unexpected,
  writeTerminalInput: unexpected,
  ...overrides,
});

const createIo = (stdin?: CliIo["stdin"]) => {
  const stderr: string[] = [];
  const stdout: string[] = [];
  const io: CliIo = {
    stderr: (text) => stderr.push(text),
    ...(stdin === undefined ? {} : { stdin }),
    stdout: (text) => stdout.push(text),
  };
  return { io, stderr, stdout };
};

const recordedAt = "2026-08-11T18:00:00.000Z";
const terminal = {
  chunkHead: "0",
  createdAt: recordedAt,
  id: "terminal_01",
  projectId: "project_01",
  revision: "1",
  schemaVersion: 1,
  state: "unavailable",
  unavailability: {
    code: "terminal_containment_unsupported",
    platform: "darwin",
  },
  updatedAt: recordedAt,
  workspaceId: "workspace_01",
  workspaceRevision: "1",
} as const;

const liveCapability = {
  assumption: "cooperative_unsandboxed_local_user_code_may_include_automation",
  hardContainment: false,
  limits: {
    cpuTime: "unavailable",
    memory: "unavailable",
    processCount: "unavailable",
    survivorCleanup: "unavailable",
    wallTime: "cooperative",
  },
  measurementSources: {
    host: "process_host",
    knownMembers: "darwin_descendant_snapshot",
  },
  releaseQualified: false,
  revocationPolicyRevision: "adr-009-local-user-interactive-terminal/v1",
  sourceCandidate: true,
  tier: "local_user_interactive_terminal",
} as const;

const controllerFenceArguments = [
  "--controller-epoch",
  "2",
  "--controller-expires-at",
  "2026-08-12T09:00:00.000Z",
  "--controller-id",
  "controller_01",
  "--controller-revision",
  "3",
  "--expected-revision",
  "9",
  "--terminal-generation",
  "1",
] as const;

const nodeUnavailable = () =>
  Effect.succeed({
    error: {
      code: "node_unavailable" as const,
      message: "The node is unavailable.",
      retryable: true,
    },
    ok: false as const,
  });

const unavailableCreation = (commandId: string) => ({
  ok: true as const,
  value: {
    accepted: false as const,
    delivery: "new" as const,
    method: "terminal.create" as const,
    receipt: {
      actorId: "actor_local_user",
      aggregateRevision: "1",
      commandId,
      createdAt: recordedAt,
      eventCursor: "1",
      method: "terminal.create" as const,
      receiptId: "receipt_terminal_01",
      schemaVersion: 1 as const,
      state: "succeeded" as const,
      target: { id: terminal.id, type: "terminal" as const },
      updatedAt: recordedAt,
    },
    terminal,
  },
});

const runUnavailableCreate = async (json: boolean) => {
  const capture = createIo();
  let observedCommandId = "";
  const cli = makeTestCli(
    makeDependencies({
      createTerminal: (input) => {
        observedCommandId = input.commandId ?? "";
        return Effect.succeed(unavailableCreation(observedCommandId));
      },
    }),
  );
  assert.equal(
    await cli(
      [
        "terminal",
        "create",
        "--workspace",
        terminal.workspaceId,
        "--command-id",
        "command_terminal_01",
        ...(json ? ["--json"] : []),
      ],
      "0.0.0",
      capture.io,
    ),
    69,
  );
  assert.equal(observedCommandId, "command_terminal_01");
  assert.deepEqual(capture.stdout, []);
  const message =
    "terminal_01 is unavailable on this darwin Node (terminal_containment_unsupported); receipt receipt_terminal_01 records it.";
  if (json) {
    assert.deepEqual(JSON.parse(capture.stderr.join("")), {
      error: {
        code: "terminal_containment_unsupported",
        message,
        retryable: false,
      },
      ok: false,
    });
  } else {
    assert.equal(capture.stderr.join(""), `maia: ${message}\n`);
  }
};

void test("fails an unavailable terminal create with its typed code, exit 69, in JSON", async () => {
  await runUnavailableCreate(true);
});

void test("fails an unavailable terminal create with its typed code, exit 69, in text", async () => {
  await runUnavailableCreate(false);
});

void test("projects compact list, show, read, and events JSON", async () => {
  const live = {
    capability: liveCapability,
    chunkHead: "0",
    cleanup: { semantic: "known_identity_members", state: "pending" },
    createdAt: recordedAt,
    eventHead: "1",
    generation: 1,
    id: "terminal_live_01",
    mutationHead: "1",
    projectId: "project_01",
    revision: "1",
    schemaVersion: "maia.terminal-session/v1alpha1",
    state: "running",
    updatedAt: recordedAt,
    viewport: { columns: 120, rows: 40 },
    workspaceId: "workspace_01",
    workspaceRevision: "1",
  } as const;
  const chunk = {
    bytesBase64: Buffer.from("ready\r\n").toString("base64"),
    capability: liveCapability,
    cursor: "1",
    generation: 1,
    recordedAt,
    schemaVersion: "maia.terminal-observer-event/v1alpha1",
    terminalId: live.id,
  } as const;
  const outputEvent = {
    bytesBase64: chunk.bytesBase64,
    capability: liveCapability,
    cursor: "1",
    recordedAt,
    schemaVersion: "maia.terminal-observer-event/v1alpha1",
    terminalGeneration: 1,
    terminalId: live.id,
    type: "output",
  } as const;
  const capture = createIo();
  const cli = makeTestCli(
    makeDependencies({
      listTerminalEvents: () =>
        Effect.succeed({
          ok: true,
          value: {
            headTerminalCursor: "1",
            items: [outputEvent],
            method: "terminal.events.list",
            terminalId: live.id,
          },
        }),
      listTerminals: () =>
        Effect.succeed({
          ok: true,
          value: {
            items: [live, { ...live, id: "terminal_live_02" }],
            method: "terminal.list",
          },
        }),
      readTerminal: () =>
        Effect.succeed({
          ok: true,
          value: {
            headChunkCursor: "1",
            items: [chunk],
            method: "terminal.read",
            terminalId: live.id,
          },
        }),
      showTerminal: () =>
        Effect.succeed({
          ok: true,
          value: { method: "terminal.show", terminal: live },
        }),
    }),
  );

  assert.equal(
    await cli(
      ["terminal", "list", "--workspace", live.workspaceId, "--json"],
      "0.0.0",
      capture.io,
    ),
    0,
  );
  const listed = JSON.parse(capture.stdout[0] ?? "");
  assert.deepEqual(listed, {
    ok: true,
    result: {
      command: "terminal.list",
      count: 2,
      items: [
        {
          generation: 1,
          id: "terminal_live_01",
          projectId: "project_01",
          revision: "1",
          state: "running",
          workspaceId: "workspace_01",
          workspaceRevision: "1",
        },
        {
          generation: 1,
          id: "terminal_live_02",
          projectId: "project_01",
          revision: "1",
          state: "running",
          workspaceId: "workspace_01",
          workspaceRevision: "1",
        },
      ],
      workspaceId: live.workspaceId,
    },
  });
  assert.equal(
    Buffer.byteLength(capture.stdout[0] ?? "", "utf8") <= 2048,
    true,
  );
  assert.doesNotMatch(capture.stdout[0] ?? "", /capability|schemaVersion/u);

  assert.equal(
    await cli(["terminal", "show", live.id, "--json"], "0.0.0", capture.io),
    0,
  );
  assert.deepEqual(JSON.parse(capture.stdout[1] ?? ""), {
    ok: true,
    result: {
      command: "terminal.show",
      terminal: {
        generation: 1,
        id: live.id,
        projectId: live.projectId,
        revision: live.revision,
        state: live.state,
        viewport: live.viewport,
        workspaceId: live.workspaceId,
        workspaceRevision: live.workspaceRevision,
      },
    },
  });

  assert.equal(
    await cli(["terminal", "read", live.id, "--json"], "0.0.0", capture.io),
    0,
  );
  assert.deepEqual(JSON.parse(capture.stdout[2] ?? ""), {
    ok: true,
    result: {
      command: "terminal.read",
      count: 1,
      headChunkCursor: "1",
      items: [
        {
          bytesBase64: chunk.bytesBase64,
          cursor: "1",
          generation: 1,
        },
      ],
      terminalId: live.id,
    },
  });

  assert.equal(
    await cli(
      ["terminal", "events", "list", "--terminal", live.id, "--json"],
      "0.0.0",
      capture.io,
    ),
    0,
  );
  assert.deepEqual(JSON.parse(capture.stdout[3] ?? ""), {
    ok: true,
    result: {
      command: "terminal.events",
      count: 1,
      headCursor: "1",
      items: [{ cursor: "1", type: "output" }],
      terminalId: live.id,
    },
  });
  assert.deepEqual(capture.stderr, []);
});

void test("prints legacy human TSV for live list, show, and events", async () => {
  const live = {
    capability: liveCapability,
    chunkHead: "0",
    cleanup: { semantic: "known_identity_members", state: "pending" },
    createdAt: recordedAt,
    eventHead: "1",
    generation: 1,
    id: "terminal_live_01",
    mutationHead: "1",
    projectId: "project_01",
    revision: "1",
    schemaVersion: "maia.terminal-session/v1alpha1",
    state: "running",
    updatedAt: recordedAt,
    viewport: { columns: 120, rows: 40 },
    workspaceId: "workspace_01",
    workspaceRevision: "1",
  } as const;
  const rejectedEvent = {
    commandId: "command_terminal_01",
    eventType: "terminal.create.rejected",
    globalCursor: "7",
    payload: {
      code: "terminal_containment_unsupported",
      platform: "darwin",
      projectId: "project_01",
      workspaceId: "workspace_01",
      workspaceRevision: "1",
    },
    recordedAt,
    schemaVersion: 1,
    terminalCursor: "1",
    terminalId: terminal.id,
  } as const;
  const capture = createIo();
  const cli = makeTestCli(
    makeDependencies({
      listTerminalEvents: () =>
        Effect.succeed({
          ok: true,
          value: {
            headTerminalCursor: "1",
            items: [rejectedEvent],
            method: "terminal.events.list",
            terminalId: terminal.id,
          },
        }),
      listTerminals: () =>
        Effect.succeed({
          ok: true,
          value: {
            items: [live, terminal],
            method: "terminal.list",
          },
        }),
      showTerminal: () =>
        Effect.succeed({
          ok: true,
          value: { method: "terminal.show", terminal: live },
        }),
    }),
  );

  assert.equal(
    await cli(
      ["terminal", "list", "--workspace", live.workspaceId],
      "0.0.0",
      capture.io,
    ),
    0,
  );
  assert.equal(
    capture.stdout[0],
    [
      "terminal_live_01\trunning\tlocal_user_interactive_terminal\tworkspace_01",
      "terminal_01\tunavailable\tterminal_containment_unsupported\tworkspace_01",
      "",
    ].join("\n"),
  );
  assert.equal(
    await cli(["terminal", "show", live.id], "0.0.0", capture.io),
    0,
  );
  assert.equal(
    capture.stdout[1],
    "terminal_live_01\trunning\tlocal_user_interactive_terminal\tworkspace_01\n",
  );
  assert.equal(
    await cli(
      ["terminal", "events", "list", "--terminal", terminal.id],
      "0.0.0",
      capture.io,
    ),
    0,
  );
  assert.equal(capture.stdout[2], "1\tterminal.create.rejected\t7\n");
  assert.deepEqual(capture.stderr, []);
});

void test("classifies unexpected terminal command failures as software errors", async () => {
  const capture = createIo();
  const cli = makeTestCli(
    makeDependencies({
      showTerminal: () =>
        Effect.die(new Error("private implementation failure")),
    }),
  );

  assert.equal(
    await cli(
      ["terminal", "show", "terminal_01", "--json"],
      "0.0.0",
      capture.io,
    ),
    70,
  );
  assert.deepEqual(JSON.parse(capture.stderr.join("")), {
    error: {
      code: "internal_error",
      message: "Maia CLI command failed.",
      retryable: false,
    },
    ok: false,
  });
  assert.deepEqual(capture.stdout, []);
  assert.doesNotMatch(
    capture.stderr.join(""),
    /private implementation failure/u,
  );
});

void test("rejects argv and oversized terminal pages before I/O", async () => {
  const capture = createIo();
  let calls = 0;
  const cli = makeTestCli(
    makeDependencies({
      createTerminal: () => {
        calls += 1;
        return unexpected();
      },
      readTerminal: () => {
        calls += 1;
        return unexpected();
      },
    }),
  );

  assert.equal(
    await cli(
      [
        "terminal",
        "create",
        "--workspace",
        "workspace_01",
        "--",
        "/bin/sh",
        "--json",
      ],
      "0.0.0",
      capture.io,
    ),
    64,
  );
  assert.equal(
    await cli(
      ["terminal", "read", "terminal_01", "--limit", "9", "--json"],
      "0.0.0",
      capture.io,
    ),
    64,
  );
  assert.equal(calls, 0);
  assert.equal(capture.stderr.length, 2);
});

void test("passes a program and its argv after '--' to an interactive create", async () => {
  const inputs: unknown[] = [];
  const capture = createIo();
  const cli = makeTestCli(
    makeDependencies({
      createTerminal: (input) => {
        inputs.push(input);
        return nodeUnavailable();
      },
    }),
  );
  const create = [
    "--json",
    "terminal",
    "create",
    "--workspace",
    "workspace_01",
    "--interactive",
  ];
  assert.equal(
    await cli(
      [...create, "--", "codex", "--model", "a b", "--json"],
      "0.0.0",
      capture.io,
    ),
    69,
  );
  assert.equal(await cli([...create, "--"], "0.0.0", capture.io), 64);
  assert.deepEqual(inputs, [
    {
      columns: 80,
      interactive: true,
      program: { argv: ["--model", "a b", "--json"], name: "codex" },
      rows: 24,
      workspaceId: "workspace_01",
    },
  ]);
});

void test("parses the bounded interactive create and controller lifecycle", async () => {
  const inputs: Record<string, unknown> = {};
  const capture = createIo();
  const cli = makeTestCli(
    makeDependencies({
      acquireTerminalController: (input) => {
        inputs.acquire = input;
        return nodeUnavailable();
      },
      createTerminal: (input) => {
        inputs.create = input;
        return nodeUnavailable();
      },
      releaseTerminalController: (input) => {
        inputs.release = input;
        return nodeUnavailable();
      },
      requestTerminalController: (input) => {
        inputs.request = input;
        return nodeUnavailable();
      },
      showTerminalControllerRequest: (input) => {
        inputs.show = input;
        return nodeUnavailable();
      },
    }),
  );
  const invoke = (arguments_: readonly string[]) =>
    cli([...arguments_, "--json"], "0.0.0", capture.io);

  assert.equal(
    await invoke([
      "terminal",
      "create",
      "--workspace",
      "workspace_01",
      "--interactive",
      "--columns",
      "100",
      "--rows",
      "40",
      "--command-id",
      "command_create_01",
    ]),
    69,
  );
  assert.equal(
    await invoke([
      "terminal",
      "controller",
      "request",
      "create",
      "--terminal",
      "terminal_01",
      "--terminal-generation",
      "1",
      "--lease-ms",
      "30000",
      "--command-id",
      "command_request_01",
    ]),
    69,
  );
  assert.equal(
    await invoke([
      "terminal",
      "controller",
      "request",
      "show",
      "controller_request_01",
      "--terminal",
      "terminal_01",
      "--terminal-generation",
      "1",
    ]),
    69,
  );
  assert.equal(
    await invoke([
      "terminal",
      "controller",
      "acquire",
      "terminal_01",
      "--request",
      "controller_request_01",
      "--terminal-generation",
      "1",
      "--expected-revision",
      "7",
      "--command-id",
      "command_acquire_01",
    ]),
    69,
  );
  assert.equal(
    await invoke([
      "terminal",
      "controller",
      "release",
      "terminal_01",
      ...controllerFenceArguments,
      "--command-id",
      "command_release_01",
    ]),
    69,
  );
  assert.deepEqual(inputs, {
    acquire: {
      commandId: "command_acquire_01",
      controllerRequestId: "controller_request_01",
      expectedTerminalRevision: "7",
      terminalGeneration: 1,
      terminalId: "terminal_01",
    },
    create: {
      columns: 100,
      commandId: "command_create_01",
      interactive: true,
      rows: 40,
      workspaceId: "workspace_01",
    },
    release: {
      commandId: "command_release_01",
      controller: {
        epoch: "2",
        expiresAt: "2026-08-12T09:00:00.000Z",
        id: "controller_01",
        revision: "3",
        terminalGeneration: 1,
        terminalId: "terminal_01",
      },
      expectedTerminalRevision: "9",
      terminalId: "terminal_01",
    },
    request: {
      commandId: "command_request_01",
      requestedLeaseDurationMs: 30_000,
      terminalGeneration: 1,
      terminalId: "terminal_01",
    },
    show: {
      controllerRequestId: "controller_request_01",
      terminalGeneration: 1,
      terminalId: "terminal_01",
    },
  });
});

void test("parses exact fenced resize, signal, and close commands", async () => {
  const inputs: Record<string, unknown> = {};
  const capture = createIo();
  const cli = makeTestCli(
    makeDependencies({
      closeTerminal: (input) => {
        inputs.close = input;
        return nodeUnavailable();
      },
      resizeTerminal: (input) => {
        inputs.resize = input;
        return nodeUnavailable();
      },
      signalTerminal: (input) => {
        inputs.signal = input;
        return nodeUnavailable();
      },
    }),
  );
  const invoke = (arguments_: readonly string[]) =>
    cli([...arguments_, "--json"], "0.0.0", capture.io);
  await invoke([
    "terminal",
    "resize",
    "terminal_01",
    ...controllerFenceArguments,
    "--columns",
    "120",
    "--rows",
    "50",
  ]);
  await invoke([
    "terminal",
    "signal",
    "terminal_01",
    ...controllerFenceArguments,
    "--signal",
    "interrupt",
  ]);
  await invoke([
    "terminal",
    "close",
    "terminal_01",
    ...controllerFenceArguments,
  ]);
  const expectedFence = {
    controller: {
      epoch: "2",
      expiresAt: "2026-08-12T09:00:00.000Z",
      id: "controller_01",
      revision: "3",
      terminalGeneration: 1,
      terminalId: "terminal_01",
    },
    expectedTerminalRevision: "9",
    terminalId: "terminal_01",
  };
  assert.deepEqual(inputs, {
    close: expectedFence,
    resize: { ...expectedFence, columns: 120, rows: 50 },
    signal: { ...expectedFence, signal: "interrupt" },
  });
});

void test("reads terminal bytes only from bounded stdin and preserves unknown truth", async () => {
  let observedInput: unknown;
  let stdinRequests = 0;
  const capture = createIo((request) => {
    stdinRequests += 1;
    assert.deepEqual(request, {
      label: "terminal input",
      maxBytes: 32 * 1024,
      maxChunks: 1024,
    });
    return Effect.succeed("printf 'ready\\n'\n");
  });
  const cli = makeTestCli(
    makeDependencies({
      writeTerminalInput: (input) => {
        observedInput = input;
        return Effect.succeed({
          ok: true,
          value: {
            byteLength: Buffer.byteLength("printf 'ready\\n'\n"),
            capability: liveCapability,
            commandId: "command_write_01",
            inputId: "input_01",
            inputSequence: 1,
            method: "terminal.input.write",
            mutationSequence: 5,
            nativeOperationSequence: 3,
            operation: "write",
            outcome: "outcome_unknown",
            reconciliation: "terminal.mutation.reconcile-required",
            replay: "forbidden",
            sha256:
              "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            terminalGeneration: 1,
            terminalId: "terminal_01",
          },
        });
      },
    }),
  );
  assert.equal(
    await cli(
      [
        "terminal",
        "input",
        "write",
        "terminal_01",
        ...controllerFenceArguments,
        "--input-id",
        "input_01",
        "--input-sequence",
        "1",
        "--command-id",
        "command_write_01",
        "--input-stdin",
        "--json",
      ],
      "0.0.0",
      capture.io,
    ),
    0,
  );
  assert.equal(stdinRequests, 1);
  assert.deepEqual(observedInput, {
    bytesBase64: Buffer.from("printf 'ready\\n'\n").toString("base64"),
    commandId: "command_write_01",
    controller: {
      epoch: "2",
      expiresAt: "2026-08-12T09:00:00.000Z",
      id: "controller_01",
      revision: "3",
      terminalGeneration: 1,
      terminalId: "terminal_01",
    },
    expectedTerminalRevision: "9",
    inputId: "input_01",
    inputSequence: 1,
    terminalId: "terminal_01",
  });
  const output = JSON.parse(capture.stdout.join(""));
  assert.equal(output.result.result.outcome, "outcome_unknown");
  assert.equal(output.result.result.replay, "forbidden");
  assert.equal(
    output.result.result.reconciliation,
    "terminal.mutation.reconcile-required",
  );
});

void test("writes typed text and named keys without reading stdin", async () => {
  const written: string[] = [];
  let stdinCalls = 0;
  const capture = createIo(() =>
    Effect.sync(() => {
      stdinCalls += 1;
      return "";
    }),
  );
  const cli = makeTestCli(
    makeDependencies({
      writeTerminalInput: (input) => {
        written.push(Buffer.from(input.bytesBase64, "base64").toString());
        return nodeUnavailable();
      },
    }),
  );
  const base = [
    "terminal",
    "input",
    "write",
    "terminal_01",
    ...controllerFenceArguments,
    "--input-id",
    "input_01",
    "--input-sequence",
    "1",
    "--json",
  ];
  await cli(
    [...base, "--text", "ls", "--keys", "Enter C-c"],
    "0.0.0",
    capture.io,
  );
  assert.deepEqual(written, ["ls\r\u0003"]);
  await cli([...base, "--keys", "Enter", "--text", "abc"], "0.0.0", capture.io);
  assert.deepEqual(written.at(-1), "\rabc");
  assert.equal(
    await cli([...base, "--keys", "enter"], "0.0.0", capture.io),
    64,
  );
  assert.equal(
    await cli([...base, "--keys", "Tab", "--input-stdin"], "0.0.0", capture.io),
    64,
  );
  assert.equal(await cli(base, "0.0.0", capture.io), 64);
  assert.equal(stdinCalls, 0);
});

void test("rejects invalid terminal metadata before consuming stdin", async () => {
  let stdinCalls = 0;
  let dependencyCalls = 0;
  const capture = createIo(() =>
    Effect.sync(() => {
      stdinCalls += 1;
      return "private\n";
    }),
  );
  const cli = makeTestCli(
    makeDependencies({
      writeTerminalInput: () => {
        dependencyCalls += 1;
        return nodeUnavailable();
      },
    }),
  );
  const valid = [
    "terminal",
    "input",
    "write",
    "terminal_01",
    ...controllerFenceArguments,
    "--input-id",
    "input_01",
    "--input-sequence",
    "1",
    "--input-stdin",
    "--json",
  ];
  const missingController = valid.filter(
    (value, index) =>
      value !== "--controller-id" && valid[index - 1] !== "--controller-id",
  );
  const invalidSequence = valid.map((value, index) =>
    valid[index - 1] === "--input-sequence"
      ? String(MAX_TERMINAL_INPUT_SEQUENCE + 1)
      : value,
  );
  const invalidTerminalId = valid.map((value) =>
    value === "terminal_01" ? "?" : value,
  );
  assert.equal(await cli(missingController, "0.0.0", capture.io), 64);
  assert.equal(await cli(invalidSequence, "0.0.0", capture.io), 64);
  assert.equal(await cli(invalidTerminalId, "0.0.0", capture.io), 64);
  assert.equal(
    await cli(["terminal", "close", "--json"], "0.0.0", capture.io),
    64,
  );
  assert.equal(stdinCalls, 0);
  assert.equal(dependencyCalls, 0);
  assert.match(
    capture.stderr.join(""),
    /The terminal input metadata is invalid\./u,
  );
  assert.match(capture.stderr.join(""), /"usage":\["maia terminal close/u);
});

void test("enforces viewport and lease caps and rejects unexposed methods", async () => {
  let createCalls = 0;
  let requestCalls = 0;
  const capture = createIo();
  const cli = makeTestCli(
    makeDependencies({
      createTerminal: () => {
        createCalls += 1;
        return nodeUnavailable();
      },
      requestTerminalController: () => {
        requestCalls += 1;
        return nodeUnavailable();
      },
    }),
  );
  const invoke = (arguments_: readonly string[]) =>
    cli([...arguments_, "--json"], "0.0.0", capture.io);
  await invoke([
    "terminal",
    "create",
    "--workspace",
    "workspace_01",
    "--interactive",
    "--columns",
    String(MAX_TERMINAL_COLUMNS),
    "--rows",
    String(MAX_TERMINAL_ROWS),
  ]);
  await invoke([
    "terminal",
    "create",
    "--workspace",
    "workspace_01",
    "--interactive",
    "--columns",
    String(MAX_TERMINAL_COLUMNS + 1),
  ]);
  await invoke([
    "terminal",
    "controller",
    "request",
    "create",
    "--terminal",
    "terminal_01",
    "--terminal-generation",
    "1",
    "--lease-ms",
    String(MAX_TERMINAL_CONTROLLER_LEASE_MS),
  ]);
  await invoke([
    "terminal",
    "controller",
    "request",
    "create",
    "--terminal",
    "terminal_01",
    "--terminal-generation",
    "1",
    "--lease-ms",
    String(MAX_TERMINAL_CONTROLLER_LEASE_MS + 1),
  ]);
  const inactiveCommands = [
    ["terminal", "controller", "renew", "terminal_01"],
    ["terminal", "delete", "terminal_01"],
    ["terminal", "observer", "attach", "terminal_01"],
    ["terminal", "observer", "check", "terminal_01"],
    ["terminal", "observer", "detach", "terminal_01"],
    ["terminal", "observer", "resync", "terminal_01"],
    ["terminal", "reconcile", "terminal_01"],
    ["terminal", "restart", "terminal_01"],
  ];
  await Promise.all(
    inactiveCommands.map(async (arguments_) => {
      assert.equal(await invoke(arguments_), 64);
    }),
  );
  assert.equal(createCalls, 1);
  assert.equal(requestCalls, 1);
});

void test("maia terminal wait forwards options, prints text and JSON, and refuses invalid flags", async () => {
  const seen: unknown[] = [];
  const io = createIo();
  const cli = makeTestCli(
    makeDependencies({
      waitTerminal: (input) => {
        seen.push(input);
        return Effect.succeed({
          ok: true as const,
          value: {
            cursor: "7",
            excerpt: "listening on :8080\n",
            method: "terminal.wait" as const,
            reason:
              input.until === "exit" ? ("exit" as const) : ("pattern" as const),
            ...(input.until === "exit" ? { exitCode: 0 } : {}),
            terminalId: input.terminalId,
          },
        });
      },
    }),
  );
  assert.equal(
    await cli(
      [
        "terminal",
        "wait",
        "terminal_01",
        "--until",
        "pattern",
        "--pattern",
        "listening on :(\\d+)",
        "--regex",
        "--timeout-ms",
        "5000",
        "--after",
        "2",
      ],
      "0.0.0",
      io.io,
    ),
    0,
  );
  assert.deepEqual(seen[0], {
    afterCursor: "2",
    pattern: "listening on :(\\d+)",
    patternMode: "regex",
    terminalId: "terminal_01",
    timeoutMs: 5000,
    until: "pattern",
  });
  assert.equal(io.stdout.join(""), "pattern\t7\nlistening on :8080\n");

  const jsonIo = createIo();
  assert.equal(
    await cli(
      ["--json", "terminal", "wait", "terminal_01"],
      "0.0.0",
      jsonIo.io,
    ),
    0,
  );
  assert.deepEqual(seen[1], { terminalId: "terminal_01", until: "exit" });
  assert.deepEqual(JSON.parse(jsonIo.stdout.join("")), {
    ok: true,
    result: {
      command: "terminal.wait",
      result: {
        cursor: "7",
        excerpt: "listening on :8080\n",
        exitCode: 0,
        method: "terminal.wait",
        reason: "exit",
        terminalId: "terminal_01",
      },
    },
  });

  const badIo = createIo();
  assert.equal(
    await cli(
      ["terminal", "wait", "terminal_01", "--pattern", "(a)\\1", "--regex"],
      "0.0.0",
      badIo.io,
    ),
    64,
  );
  assert.equal(
    await cli(
      [
        "terminal",
        "wait",
        "terminal_01",
        "--until",
        "quiet",
        "--quiet-ms",
        "50",
      ],
      "0.0.0",
      badIo.io,
    ),
    64,
  );
  assert.equal(seen.length, 2);
});

void test("maia terminal screen prints rows in human mode, structured JSON in --json mode, and rejects missing id", async () => {
  const seen: unknown[] = [];
  const snapshot = {
    altScreen: true,
    cols: 20,
    cursor: { col: 3, row: 1, visible: false },
    cursorSeq: "12",
    method: "terminal.screen" as const,
    rows: ["┌───┐", "alt"],
    rowsCount: 2,
    terminalId: "terminal_01",
    title: "tui",
    truncated: false,
  };
  const cli = makeTestCli(
    makeDependencies({
      readTerminalScreen: (input) => {
        seen.push(input);
        return Effect.succeed({ ok: true, value: snapshot });
      },
    }),
  );

  const io = createIo();
  assert.equal(
    await cli(["terminal", "screen", "terminal_01"], "0.0.0", io.io),
    0,
  );
  assert.deepEqual(seen[0], { terminalId: "terminal_01" });
  assert.equal(io.stdout.join(""), "┌───┐\nalt\n");

  const jsonIo = createIo();
  assert.equal(
    await cli(
      ["--json", "terminal", "screen", "terminal_01"],
      "0.0.0",
      jsonIo.io,
    ),
    0,
  );
  assert.deepEqual(JSON.parse(jsonIo.stdout.join("")), {
    ok: true,
    result: {
      command: "terminal.screen",
      result: snapshot,
    },
  });

  const badIo = createIo();
  assert.equal(await cli(["terminal", "screen"], "0.0.0", badIo.io), 64);
  assert.equal(seen.length, 2);
});
