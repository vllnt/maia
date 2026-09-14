import assert from "node:assert/strict";
import test from "node:test";

import { type CliDependencies, type CliIo, makeCli } from "../index.js";

const createIo = () => {
  const stderr: string[] = [];
  const stdout: string[] = [];
  const io: CliIo = {
    stderr(text) {
      stderr.push(text);
    },
    stdout(text) {
      stdout.push(text);
    },
  };
  return { io, stderr, stdout };
};

const unexpected = (): Promise<never> =>
  Promise.reject(new Error("The dependency should not be called."));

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

const unavailable = {
  error: {
    code: "node_unavailable",
    message: "The local Maia node is unavailable.",
    retryable: true,
  },
  ok: false,
} as const;

void test("routes catalog and workspace show through their exact operations", async () => {
  const catalogCapture = createIo();
  const showCapture = createIo();
  let catalogCalls = 0;
  const shown: string[] = [];
  const cli = makeCli(
    makeDependencies({
      readExecutionCatalog: () => {
        catalogCalls += 1;
        return Promise.resolve(unavailable);
      },
      showWorkspaceExecution: (workspaceId) => {
        shown.push(workspaceId);
        return Promise.resolve(unavailable);
      },
    }),
  );

  assert.equal(
    await cli(["execution", "catalog", "--json"], "0.0.0", catalogCapture.io),
    69,
  );
  assert.equal(
    await cli(
      ["workspace", "execution", "show", "workspace_01", "--json"],
      "0.0.0",
      showCapture.io,
    ),
    69,
  );
  assert.equal(catalogCalls, 1);
  assert.deepEqual(shown, ["workspace_01"]);
});

void test("parses a bounded execution command after the argv separator", async () => {
  const capture = createIo();
  const inputs: unknown[] = [];
  const cli = makeCli(
    makeDependencies({
      runExecutionCommand: (input) => {
        inputs.push(input);
        return Promise.resolve({
          ...unavailable,
          recovery: { commandId: input.commandId ?? "generated" },
        });
      },
    }),
  );
  assert.equal(
    await cli(
      [
        "execution",
        "command",
        "run",
        "exec_01",
        "--expected-revision",
        "1",
        "--command-id",
        "command_run_01",
        "--",
        "/usr/bin/true",
        "--flag",
        "value",
        "--json",
      ],
      "0.0.0",
      capture.io,
    ),
    69,
  );
  assert.deepEqual(inputs, [
    {
      argv: ["--flag", "value"],
      commandId: "command_run_01",
      executable: "/usr/bin/true",
      expectedRevision: "1",
      instanceId: "exec_01",
    },
  ]);
});

void test("parses initial Session/Attempt placement create and show", async () => {
  const created: unknown[] = [];
  const shown: unknown[] = [];
  const cli = makeCli(
    makeDependencies({
      createExecutionPlacement: (input) => {
        created.push(input);
        return Promise.resolve(unavailable);
      },
      showExecutionPlacement: (input) => {
        shown.push(input);
        return Promise.resolve(unavailable);
      },
    }),
  );
  const commands = [
    [
      "execution",
      "placement",
      "create",
      "session",
      "session_01",
      "exec_01",
      "--expected-session-revision",
      "1",
      "--expected-workspace-revision",
      "2",
      "--expected-instance-revision",
      "1",
      "--command-id",
      "command_session",
    ],
    [
      "execution",
      "placement",
      "create",
      "attempt",
      "run_01",
      "task_01",
      "attempt_01",
      "exec_01",
      "--expected-attempt-revision",
      "1",
      "--expected-workspace-revision",
      "2",
      "--expected-instance-revision",
      "1",
      "--command-id",
      "command_attempt",
    ],
    ["execution", "placement", "show", "session", "session_01"],
    ["execution", "placement", "show", "attempt", "attempt_01"],
  ];
  const outcomes = await Promise.all(
    commands.map((command) =>
      cli([...command, "--json"], "0.0.0", createIo().io),
    ),
  );
  assert.deepEqual(outcomes, [69, 69, 69, 69]);
  assert.deepEqual(created, [
    {
      commandId: "command_session",
      expectedFencingEpoch: "0",
      expectedInstanceRevision: "1",
      expectedPlacementRevision: "0",
      expectedSessionRevision: "1",
      expectedWorkspaceRevision: "2",
      instanceId: "exec_01",
      sessionId: "session_01",
    },
    {
      attemptId: "attempt_01",
      commandId: "command_attempt",
      expectedAttemptRevision: "1",
      expectedFencingEpoch: "0",
      expectedInstanceRevision: "1",
      expectedPlacementRevision: "0",
      expectedWorkspaceRevision: "2",
      instanceId: "exec_01",
      runId: "run_01",
      taskId: "task_01",
    },
  ]);
  assert.deepEqual(shown, [
    { kind: "session", ownerId: "session_01" },
    { kind: "attempt", ownerId: "attempt_01" },
  ]);
});

void test("rejects placement revision flags for the wrong owner kind", async () => {
  let calls = 0;
  const cli = makeCli(
    makeDependencies({
      createExecutionPlacement: () => {
        calls += 1;
        return Promise.resolve(unavailable);
      },
    }),
  );
  const common = [
    "--expected-workspace-revision",
    "2",
    "--expected-instance-revision",
    "1",
    "--json",
  ];
  assert.equal(
    await cli(
      [
        "execution",
        "placement",
        "create",
        "session",
        "session_01",
        "exec_01",
        "--expected-session-revision",
        "1",
        "--expected-attempt-revision",
        "1",
        ...common,
      ],
      "0.0.0",
      createIo().io,
    ),
    64,
  );
  assert.equal(
    await cli(
      [
        "execution",
        "placement",
        "create",
        "attempt",
        "run_01",
        "task_01",
        "attempt_01",
        "exec_01",
        "--expected-attempt-revision",
        "1",
        "--expected-session-revision",
        "1",
        ...common,
      ],
      "0.0.0",
      createIo().io,
    ),
    64,
  );
  assert.equal(calls, 0);
});

void test("parses one bounded registered-folder file read", async () => {
  const capture = createIo();
  const inputs: unknown[] = [];
  const cli = makeCli(
    makeDependencies({
      readExecutionFile: (input) => {
        inputs.push(input);
        return Promise.resolve({
          ...unavailable,
          recovery: { commandId: input.commandId ?? "generated" },
        });
      },
    }),
  );
  assert.equal(
    await cli(
      [
        "execution",
        "file",
        "read",
        "exec_01",
        "src/index.ts",
        "--expected-revision",
        "4",
        "--command-id",
        "command_file_read_01",
        "--json",
      ],
      "0.0.0",
      capture.io,
    ),
    69,
  );
  assert.deepEqual(inputs, [
    {
      commandId: "command_file_read_01",
      expectedRevision: "4",
      instanceId: "exec_01",
      relativePath: "src/index.ts",
    },
  ]);
});

void test("parses separate set and clear commands into one mutation", async () => {
  const captures = [createIo(), createIo()];
  const inputs: unknown[] = [];
  const cli = makeCli(
    makeDependencies({
      configureWorkspaceExecution: (input) => {
        inputs.push(input);
        return Promise.resolve({
          ...unavailable,
          recovery: { commandId: input.commandId ?? "generated" },
        });
      },
    }),
  );

  assert.equal(
    await cli(
      [
        "workspace",
        "execution",
        "set",
        "workspace_01",
        "--profile",
        "execution_profile_local_host",
        "--expected-revision",
        "1",
        "--command-id",
        "command_set_01",
        "--json",
      ],
      "0.0.0",
      captures[0]?.io ?? createIo().io,
    ),
    69,
  );
  assert.equal(
    await cli(
      [
        "workspace",
        "execution",
        "clear",
        "workspace_01",
        "--expected-revision",
        "2",
        "--command-id",
        "command_clear_01",
        "--json",
      ],
      "0.0.0",
      captures[1]?.io ?? createIo().io,
    ),
    69,
  );
  assert.deepEqual(inputs, [
    {
      commandId: "command_set_01",
      expectedRevision: "1",
      operation: "set",
      selection: { id: "execution_profile_local_host", kind: "profile" },
      workspaceId: "workspace_01",
    },
    {
      commandId: "command_clear_01",
      expectedRevision: "2",
      operation: "clear",
      workspaceId: "workspace_01",
    },
  ]);
});

void test("rejects ambiguous set input before dependency I/O", async () => {
  const capture = createIo();
  let calls = 0;
  const cli = makeCli(
    makeDependencies({
      configureWorkspaceExecution: () => {
        calls += 1;
        return unexpected();
      },
    }),
  );
  assert.equal(
    await cli(
      [
        "workspace",
        "execution",
        "set",
        "workspace_01",
        "--profile",
        "execution_profile_local_host",
        "--policy",
        "placement_policy_local_default",
        "--expected-revision",
        "1",
        "--json",
      ],
      "0.0.0",
      capture.io,
    ),
    64,
  );
  assert.equal(calls, 0);
  assert.match(capture.stderr.join(""), /Exactly one/u);
});
