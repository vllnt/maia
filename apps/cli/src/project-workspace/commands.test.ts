import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";

import * as Effect from "effect/Effect";

import { type CliDependencies, type CliIo, makeCli } from "../index.js";
import { makeTestCli, unexpected } from "../testing/cli.js";
import {
  answeringTransport,
  scriptedConnection,
  scriptedConnector,
  scriptedDependencies,
} from "../testing/scripted-node.js";

const createIo = (stdin?: CliIo["stdin"]) => {
  const stderr: string[] = [];
  const stdout: string[] = [];
  const io: CliIo = {
    stderr(text) {
      stderr.push(text);
    },
    ...(stdin === undefined ? {} : { stdin }),
    stdout(text) {
      stdout.push(text);
    },
  };

  return { io, stderr, stdout };
};

const unavailable = () =>
  Effect.succeed({
    error: {
      code: "node_unavailable" as const,
      message:
        "The local Maia node is unavailable: start it with 'maia-node', then retry.",
      retryable: true,
    },
    ok: false as const,
  });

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

void test("classifies invalid cursors before I/O and renders mutation recovery", async () => {
  const invalidCapture = createIo();
  const recoveryCapture = createIo();
  let listCalls = 0;
  const cli = makeTestCli(
    makeDependencies({
      listProjects: () => {
        listCalls += 1;
        return unexpected();
      },
      registerProject: () =>
        Effect.succeed({
          error: {
            code: "node_unavailable",
            message:
              "The local Maia node is unavailable: start it with 'maia-node', then retry.",
            retryable: true,
          },
          ok: false,
          recovery: { commandId: "command_recovery_01" },
        }),
    }),
  );

  assert.equal(
    await cli(
      ["project", "list", "--after", "9223372036854775808", "--json"],
      "0.0.0",
      invalidCapture.io,
    ),
    64,
  );
  assert.equal(listCalls, 0);
  assert.equal(
    await cli(
      ["project", "register", ".", "--json"],
      "0.0.0",
      recoveryCapture.io,
    ),
    69,
  );
  assert.deepEqual(JSON.parse(recoveryCapture.stderr.join("")), {
    error: {
      code: "node_unavailable",
      message:
        "The local Maia node is unavailable: start it with 'maia-node', then retry.",
      retryable: true,
    },
    ok: false,
    recovery: { commandId: "command_recovery_01" },
  });
});

void test("parses compact commands through injected project operations", async () => {
  const project = {
    createdAt: "2026-08-09T20:00:00.000Z",
    id: "project_01",
    name: "Maia",
    revision: "1",
    schemaVersion: 1,
    updatedAt: "2026-08-09T20:00:00.000Z",
  } as const;
  const workspace = {
    createdAt: project.createdAt,
    id: "workspace_01",
    kind: "local-main",
    name: "main",
    projectId: project.id,
    revision: "1",
    schemaVersion: 1,
    state: "ready",
    updatedAt: project.updatedAt,
  } as const;
  const repository = {
    createdAt: project.createdAt,
    id: "repository_01",
    locationId: "location_01",
    name: "Maia",
    projectId: project.id,
    revision: "1",
    schemaVersion: 1,
    updatedAt: project.updatedAt,
    vcs: "git",
  } as const;
  const checkoutFolder = {
    baseRevision: "a".repeat(40),
    branch: "main",
    createdAt: project.createdAt,
    dirty: false,
    headRevision: "a".repeat(40),
    id: "checkout_01",
    locationId: repository.locationId,
    mode: "canonical",
    ownership: { cleanup: "never", kind: "canonical" },
    repositoryId: repository.id,
    revision: "1",
    role: "primary",
    schemaVersion: 1,
    state: "ready",
    updatedAt: project.updatedAt,
    workspaceId: workspace.id,
  } as const;
  let registrationInput: unknown;
  let listInput: unknown;
  const dependencies = makeDependencies({
    listWorkspaces: (input) => {
      listInput = input;
      return Effect.succeed({
        ok: true,
        value: { items: [workspace], method: "workspace.list" },
      });
    },
    registerProject: (input) => {
      registrationInput = input;
      return Effect.succeed({
        ok: true,
        value: {
          checkoutFolder,
          delivery: "new",
          method: "project.register",
          project,
          receipt: {
            actorId: "actor_local_user",
            aggregateRevision: "1",
            commandId: "command_01",
            createdAt: project.createdAt,
            eventCursor: "1",
            method: "project.register",
            receiptId: "receipt_01",
            schemaVersion: 1,
            state: "succeeded",
            target: { id: project.id, type: "project" },
            updatedAt: project.updatedAt,
          },
          repository,
          workspace,
        },
      });
    },
    showProject: () =>
      Effect.succeed({
        ok: true,
        value: { method: "project.show", project, repositories: [] },
      }),
  });
  const cli = makeTestCli(dependencies);
  const addCapture = createIo();
  const listCapture = createIo();

  assert.equal(
    await cli(
      [
        "project",
        "register",
        "/code/maia",
        "--name",
        "Maia",
        "--command-id",
        "command_01",
        "--json",
      ],
      "0.0.0",
      addCapture.io,
    ),
    0,
  );
  assert.deepEqual(registrationInput, {
    commandId: "command_01",
    name: "Maia",
    path: "/code/maia",
  });
  assert.equal(
    JSON.parse(addCapture.stdout.join("")).result.command,
    "project.register",
  );
  const registerText = createIo();
  await cli(["project", "register", "/code/maia"], "0.0.0", registerText.io);
  assert.equal(
    registerText.stdout.join(""),
    "project:    project_01\nworkspace:  workspace_01\nrepository: repository_01\nnext: maia session create --project project_01 --base <branch> --harness codex-cli --text '<task>'\n",
  );
  const showText = createIo();
  await cli(["project", "show", project.id], "0.0.0", showText.io);
  assert.equal(
    showText.stdout.join(""),
    "project:  project_01\nname:     Maia\nrevision: 1\n",
  );

  assert.equal(
    await cli(
      [
        "workspace",
        "list",
        "--project",
        project.id,
        "--limit",
        "10",
        "--after",
        "2",
        "--json",
      ],
      "0.0.0",
      listCapture.io,
    ),
    0,
  );
  assert.deepEqual(listInput, {
    afterCursor: "2",
    limit: 10,
    projectId: project.id,
  });
});

void test("parses multi-project Workspace control with exact revision fences", async () => {
  const inputs: unknown[] = [];
  const cli = makeCli(
    makeDependencies({
      attachWorkspaceMembership: (input) => {
        inputs.push(input);
        return unavailable();
      },
      selectWorkspace: (input) => {
        inputs.push(input);
        return unavailable();
      },
      showWorkspaceContext: () => {
        inputs.push({});
        return unavailable();
      },
    }),
  );

  const exitCodes = await Effect.runPromise(
    Effect.forEach(
      [
        [
          "workspace",
          "membership",
          "attach",
          "workspace_01",
          "--project",
          "project_02",
          "--repository",
          "repository_02",
          "--expected-workspace-revision",
          "1",
          "--expected-context-revision",
          "3",
          "--command-id",
          "command_attach",
          "--json",
        ],
        [
          "workspace",
          "select",
          "workspace_01",
          "--project",
          "project_02",
          "--repository",
          "repository_02",
          "--expected-active-workspace-id",
          "workspace_01",
          "--expected-active-context-revision",
          "4",
          "--expected-workspace-revision",
          "2",
          "--expected-context-revision",
          "4",
          "--command-id",
          "command_select",
          "--json",
        ],
        ["workspace", "context", "show", "--json"],
      ],
      (arguments_) => cli(arguments_, "0.0.0", createIo().io),
    ),
  );
  assert.deepEqual(exitCodes, [69, 69, 69]);

  assert.deepEqual(inputs, [
    {
      commandId: "command_attach",
      expectedContextRevision: "3",
      expectedWorkspaceRevision: "1",
      projectId: "project_02",
      repositoryId: "repository_02",
      workspaceId: "workspace_01",
    },
    {
      commandId: "command_select",
      expectedActiveContextRevision: "4",
      expectedActiveWorkspaceId: "workspace_01",
      expectedContextRevision: "4",
      expectedWorkspaceRevision: "2",
      projectId: "project_02",
      repositoryId: "repository_02",
      workspaceId: "workspace_01",
    },
    {},
  ]);
});

void test("rejects incomplete Workspace selection before I/O", async () => {
  let calls = 0;
  const cli = makeTestCli(
    makeDependencies({
      selectWorkspace: () => {
        calls += 1;
        return unexpected();
      },
    }),
  );
  assert.equal(
    await cli(
      [
        "workspace",
        "select",
        "workspace_01",
        "--project",
        "project_02",
        "--repository",
        "repository_02",
        "--expected-workspace-revision",
        "1",
        "--json",
      ],
      "0.0.0",
      createIo().io,
    ),
    64,
  );
  assert.equal(calls, 0);
});

void test("bounds default list output and neutralizes terminal controls", async () => {
  const createdAt = "2026-08-09T20:00:00.000Z";
  const identifier = `project_${"a".repeat(120)}`;
  const makeProject = (name: string) => ({
    createdAt,
    id: identifier,
    name,
    revision: "9223372036854775807",
    schemaVersion: 1 as const,
    updatedAt: createdAt,
  });
  let requestedLimit = 0;
  const dependencies = makeDependencies({
    listProjects: (input) => {
      requestedLimit = input.limit;
      return Effect.succeed({
        ok: true,
        value: {
          items: [makeProject("界".repeat(128)), makeProject("界".repeat(128))],
          method: "project.list",
          nextCursor: "2",
        },
      });
    },
  });
  const jsonCapture = createIo();
  const humanCapture = createIo();
  const cli = makeTestCli(dependencies);

  assert.equal(
    await cli(["project", "list", "--json"], "0.0.0", jsonCapture.io),
    0,
  );
  assert.equal(requestedLimit, 20);
  assert.ok(Buffer.byteLength(jsonCapture.stdout.join(""), "utf8") <= 2048);

  const unsafeDependencies = makeDependencies({
    listProjects: () =>
      Effect.succeed({
        ok: true,
        value: {
          items: [
            makeProject(
              `safe${String.fromCodePoint(27)}]0;owned${String.fromCodePoint(7)}\nforged`,
            ),
          ],
          method: "project.list",
        },
      }),
  });
  assert.equal(
    await makeTestCli(unsafeDependencies)(
      ["project", "list"],
      "0.0.0",
      humanCapture.io,
    ),
    0,
  );
  assert.equal(
    humanCapture.stdout.join("").includes(String.fromCodePoint(27)),
    false,
  );
  assert.equal(humanCapture.stdout.join("").includes("\nforged"), false);
});

void test("a human list the Node continues past its page names the next page", async () => {
  const createdAt = "2026-08-09T20:00:00.000Z";
  const dependencies = makeDependencies({
    listProjects: () =>
      Effect.succeed({
        ok: true,
        value: {
          items: [
            {
              createdAt,
              id: "project_01",
              name: "project-01",
              revision: "1",
              schemaVersion: 1 as const,
              updatedAt: createdAt,
            },
          ],
          method: "project.list",
          nextCursor: "20",
        },
      }),
  });
  const capture = createIo();
  assert.equal(
    await makeTestCli(dependencies)(["project", "list"], "0.0.0", capture.io),
    0,
  );
  assert.match(capture.stdout.join(""), /\nnext: --after 20\n$/u);
});

void test("parses the exact W2 worktree and checkpoint command surface", async () => {
  const calls: { readonly input: unknown; readonly name: string }[] = [];
  const succeed = (name: string) => (input: unknown) => {
    calls.push({ input, name });
    return Effect.succeed({
      error: {
        code: "node_unavailable" as const,
        message: "test stop after parse",
        retryable: true,
      },
      ok: false as const,
    });
  };
  const dependencies = makeDependencies({
    createExecutionCheckpoint: succeed("checkpoint.create"),
    createExecutionWorktree: succeed("worktree.create"),
    importExecutionWorktree: succeed("worktree.import"),
    planExecutionWorktreeRemove: succeed("worktree.remove.plan"),
    reconcileExecutionWorktree: succeed("worktree.reconcile"),
    removeExecutionWorktree: succeed("worktree.remove.apply"),
    showExecutionCheckpoint: succeed("checkpoint.show"),
    showExecutionWorktreeStatus: succeed("worktree.status"),
  });
  const cli = makeTestCli(dependencies);
  const invoke = (arguments_: readonly string[]) =>
    cli([...arguments_, "--json"], "0.0.0", createIo().io);
  const head = "a".repeat(40);
  const digest = `sha256:${"b".repeat(64)}`;

  assert.equal(
    await invoke([
      "execution",
      "worktree",
      "create",
      "--project",
      "project_01",
      "--repository",
      "repository_01",
      "--base",
      head,
      "--expected-project-revision",
      "1",
      "--command-id",
      "command_create",
    ]),
    69,
  );
  assert.equal(
    await invoke([
      "execution",
      "worktree",
      "import",
      "/tmp/worktree",
      "--project",
      "project_01",
      "--repository",
      "repository_01",
      "--expected-project-revision",
      "1",
      "--command-id",
      "command_import",
    ]),
    69,
  );
  assert.equal(
    await invoke(["execution", "worktree", "status", "workspace_01"]),
    69,
  );
  assert.equal(
    await invoke([
      "execution",
      "worktree",
      "reconcile",
      "operation_01",
      "--expected-operation-revision",
      "3",
      "--command-id",
      "command_reconcile",
    ]),
    69,
  );
  assert.equal(
    await invoke(["execution", "worktree", "remove", "plan", "workspace_01"]),
    69,
  );
  assert.equal(
    await invoke([
      "execution",
      "worktree",
      "remove",
      "apply",
      "workspace_01",
      "--plan",
      "plan_01",
      "--plan-digest",
      digest,
      "--expected-workspace-revision",
      "4",
      "--command-id",
      "command_remove",
    ]),
    69,
  );
  assert.equal(
    await invoke([
      "execution",
      "checkpoint",
      "create",
      "--instance",
      "exec_01",
      "--expected-instance-revision",
      "2",
      "--command-id",
      "command_checkpoint",
    ]),
    69,
  );
  assert.equal(
    await invoke(["execution", "checkpoint", "show", "checkpoint_01"]),
    69,
  );

  assert.deepEqual(calls, [
    {
      input: {
        baseRevision: head,
        commandId: "command_create",
        expectedProjectRevision: "1",
        kind: "git-worktree",
        projectId: "project_01",
        repositoryId: "repository_01",
      },
      name: "worktree.create",
    },
    {
      input: {
        commandId: "command_import",
        expectedProjectRevision: "1",
        kind: "git-worktree",
        projectId: "project_01",
        repositoryId: "repository_01",
        rootPath: "/tmp/worktree",
      },
      name: "worktree.import",
    },
    { input: "workspace_01", name: "worktree.status" },
    {
      input: {
        commandId: "command_reconcile",
        expectedOperationRevision: "3",
        operationId: "operation_01",
      },
      name: "worktree.reconcile",
    },
    { input: "workspace_01", name: "worktree.remove.plan" },
    {
      input: {
        commandId: "command_remove",
        expectedWorkspaceRevision: "4",
        planDigest: digest,
        planId: "plan_01",
        workspaceId: "workspace_01",
      },
      name: "worktree.remove.apply",
    },
    {
      input: {
        commandId: "command_checkpoint",
        expectedInstanceRevision: "2",
        instanceId: "exec_01",
      },
      name: "checkpoint.create",
    },
    { input: "checkpoint_01", name: "checkpoint.show" },
  ]);
});

void test("records lists and shows project context notes without a second confirmation", async () => {
  const recordedAt = "2026-09-14T12:00:00.000Z";
  const note = {
    attribution: "user" as const,
    body: "Prefer receipts over chat memory.",
    createdAt: recordedAt,
    id: "note_01",
    projectId: "project_01",
    schemaVersion: 1 as const,
    sequence: "1",
  };
  const receipt = {
    actorId: "actor_local_user",
    aggregateRevision: "1",
    commandId: "command_context_01",
    createdAt: recordedAt,
    eventCursor: "1",
    method: "project.context.record" as const,
    receiptId: "receipt_context_01",
    schemaVersion: 1 as const,
    state: "succeeded" as const,
    target: { id: "project_01", type: "project" as const },
    updatedAt: recordedAt,
  };
  let recordInput: unknown;
  let listInput: unknown;
  let showInput: unknown;
  const cli = makeTestCli(
    makeDependencies({
      listProjectContext: (input) => {
        listInput = input;
        return Effect.succeed({
          ok: true,
          value: { items: [note], method: "project.context.list" },
        });
      },
      recordProjectContext: (input) => {
        recordInput = input;
        return Effect.succeed({
          ok: true,
          value: {
            delivery: "new",
            method: "project.context.record",
            note,
            receipt,
          },
        });
      },
      showProjectContext: (noteId) => {
        showInput = noteId;
        return Effect.succeed({
          ok: true,
          value: { method: "project.context.show", note },
        });
      },
    }),
  );
  const recordCapture = createIo(() =>
    Effect.succeed("Prefer receipts over chat memory."),
  );
  assert.equal(
    await cli(
      [
        "project",
        "context",
        "record",
        "--project",
        "project_01",
        "--body-stdin",
        "--command-id",
        "command_context_01",
        "--json",
      ],
      "0.0.0",
      recordCapture.io,
    ),
    0,
  );
  assert.deepEqual(recordInput, {
    body: "Prefer receipts over chat memory.",
    commandId: "command_context_01",
    projectId: "project_01",
  });
  assert.equal(
    JSON.parse(recordCapture.stdout.join("")).result.command,
    "project.context.record",
  );
  const listCapture = createIo();
  assert.equal(
    await cli(
      ["project", "context", "list", "--project", "project_01", "--json"],
      "0.0.0",
      listCapture.io,
    ),
    0,
  );
  assert.deepEqual(listInput, {
    afterCursor: "0",
    limit: 20,
    projectId: "project_01",
  });
  const showCapture = createIo();
  assert.equal(
    await cli(
      ["project", "context", "show", "note_01", "--json"],
      "0.0.0",
      showCapture.io,
    ),
    0,
  );
  assert.equal(showInput, "note_01");
});

const unavailableResult = {
  error: {
    code: "node_unavailable",
    message:
      "The local Maia node is unavailable: start it with 'maia-node', then retry.",
    retryable: true,
  },
  ok: false,
} as const;

void test("routes catalog and workspace show through their exact operations", async () => {
  const catalogCapture = createIo();
  const showCapture = createIo();
  let catalogCalls = 0;
  const shown: string[] = [];
  const cli = makeTestCli(
    makeDependencies({
      readExecutionCatalog: () => {
        catalogCalls += 1;
        return Effect.succeed(unavailableResult);
      },
      showWorkspaceExecution: (workspaceId) => {
        shown.push(workspaceId);
        return Effect.succeed(unavailableResult);
      },
    }),
  );

  assert.equal(
    await cli(
      ["execution", "catalog", "show", "--json"],
      "0.0.0",
      catalogCapture.io,
    ),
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
  const cli = makeTestCli(
    makeDependencies({
      runExecutionCommand: (input) => {
        inputs.push(input);
        return Effect.succeed({
          ...unavailableResult,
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
      argv: ["--flag", "value", "--json"],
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
  const cli = makeTestCli(
    makeDependencies({
      createExecutionPlacement: (input) => {
        created.push(input);
        return Effect.succeed(unavailableResult);
      },
      showExecutionPlacement: (input) => {
        shown.push(input);
        return Effect.succeed(unavailableResult);
      },
    }),
  );
  const commands = [
    [
      "execution",
      "placement",
      "create",
      "--session",
      "session_01",
      "--instance",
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
      "--attempt",
      "attempt_01",
      "--run",
      "run_01",
      "--task",
      "task_01",
      "--instance",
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
    ["execution", "placement", "show", "--session", "session_01"],
    ["execution", "placement", "show", "--attempt", "attempt_01"],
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
  const cli = makeTestCli(
    makeDependencies({
      createExecutionPlacement: () => {
        calls += 1;
        return Effect.succeed(unavailableResult);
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
  const cli = makeTestCli(
    makeDependencies({
      readExecutionFile: (input) => {
        inputs.push(input);
        return Effect.succeed({
          ...unavailableResult,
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
  const cli = makeTestCli(
    makeDependencies({
      configureWorkspaceExecution: (input) => {
        inputs.push(input);
        return Effect.succeed({
          ...unavailableResult,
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
        "--execution-profile",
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
  const cli = makeTestCli(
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
        "--execution-profile",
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

const attachedAt = "2026-09-14T12:00:00.000Z";
const attachment = {
  checkoutFolder: {
    baseRevision: "a".repeat(40),
    branch: "main",
    createdAt: attachedAt,
    dirty: false,
    headRevision: "b".repeat(40),
    id: "checkout_01",
    locationId: "location_01",
    mode: "canonical",
    ownership: { cleanup: "never", kind: "canonical" },
    repositoryId: "repository_01",
    revision: "1",
    role: "attached",
    schemaVersion: 1,
    state: "ready",
    updatedAt: attachedAt,
    workspaceId: "workspace_01",
  },
  delivery: "new",
  method: "workspace.repository.attach",
  receipt: {
    actorId: "actor_local_user",
    aggregateRevision: "4",
    commandId: "command_attach_01",
    createdAt: attachedAt,
    eventCursor: "9",
    method: "workspace.repository.attach",
    receiptId: "receipt_attach_01",
    schemaVersion: 1,
    state: "succeeded",
    target: { id: "workspace_01", type: "workspace" },
    updatedAt: attachedAt,
  },
  repository: {
    createdAt: attachedAt,
    id: "repository_01",
    locationId: "location_01",
    name: "alpha",
    projectId: "project_01",
    revision: "1",
    schemaVersion: 1,
    updatedAt: attachedAt,
    vcs: "git",
  },
  workspace: {
    createdAt: attachedAt,
    id: "workspace_01",
    kind: "local-main",
    name: "Main",
    projectId: "project_01",
    revision: "4",
    schemaVersion: 1,
    state: "ready",
    updatedAt: attachedAt,
  },
} as const;

/** The production CLI over a scripted Node that answers every request with `attachment`. */
const attachCli = (requests: unknown[]) =>
  makeCli(
    scriptedDependencies(
      scriptedConnector(
        scriptedConnection(answeringTransport(attachment, requests)),
      ),
    ),
  );

void test("workspace repository attach sends one compare-and-set request with an absolute root and its basename", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const requests: unknown[] = [];
      const capture = createIo();
      assert.equal(
        yield* attachCli(requests)(
          [
            "--json",
            "workspace",
            "repository",
            "attach",
            "repos/alpha",
            "--workspace",
            "workspace_01",
            "--expected-revision",
            "3",
            "--command-id",
            "command_attach_01",
          ],
          "0.0.0",
          capture.io,
        ),
        0,
      );
      assert.deepEqual(requests, [
        {
          method: "workspace.repository.attach",
          parameters: {
            commandId: "command_attach_01",
            expectedRevision: "3",
            name: "alpha",
            rootPath: resolve("repos/alpha"),
            workspaceId: "workspace_01",
          },
        },
      ]);
      assert.deepEqual(capture.stderr, []);
      assert.deepEqual(JSON.parse(capture.stdout.join("")), {
        ok: true,
        result: {
          command: "workspace.repository.attach",
          result: {
            checkoutFolderId: "checkout_01",
            delivery: "new",
            receipt: attachment.receipt,
            repositoryId: "repository_01",
            workspaceId: "workspace_01",
            workspaceRevision: "4",
          },
        },
      });
    }),
  ));

void test("workspace repository attach keeps a given --name", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const requests: unknown[] = [];
      assert.equal(
        yield* attachCli(requests)(
          [
            "--json",
            "workspace",
            "repository",
            "attach",
            ".",
            "--workspace",
            "workspace_01",
            "--expected-revision",
            "3",
            "--name",
            "Alpha",
          ],
          "0.0.0",
          createIo().io,
        ),
        0,
      );
      assert.equal(requests.length, 1);
      const [request] = requests;
      assert.equal(
        typeof request === "object" && request !== null
          ? Reflect.get(Reflect.get(request, "parameters"), "name")
          : undefined,
        "Alpha",
      );
    }),
  ));

(
  [
    ["--workspace", ["--expected-revision", "3"]],
    ["--expected-revision", ["--workspace", "workspace_01"]],
  ] as const
).forEach(([missing, given]) => {
  void test(`workspace repository attach without ${missing} exits 64 and sends nothing`, () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const requests: unknown[] = [];
        const capture = createIo();
        assert.equal(
          yield* attachCli(requests)(
            ["--json", "workspace", "repository", "attach", ".", ...given],
            "0.0.0",
            capture.io,
          ),
          64,
        );
        assert.deepEqual(requests, []);
        assert.deepEqual(capture.stdout, []);
        assert.equal(
          JSON.parse(capture.stderr.join("")).error.code,
          "invalid_argument",
        );
      }),
    ));
});
