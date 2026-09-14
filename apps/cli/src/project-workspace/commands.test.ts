import assert from "node:assert/strict";
import test from "node:test";

import { type CliDependencies, type CliIo, makeCli } from "../index.js";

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

const unexpected = (): Promise<never> =>
  Promise.reject(new Error("The dependency should not be called."));

const unavailable = () =>
  Promise.resolve({
    error: {
      code: "node_unavailable" as const,
      message: "The local Maia node is unavailable.",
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
  const cli = makeCli(
    makeDependencies({
      listProjects: () => {
        listCalls += 1;
        return unexpected();
      },
      registerProject: () =>
        Promise.resolve({
          error: {
            code: "node_unavailable",
            message: "The local Maia node is unavailable.",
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
    await cli(["project", "add", ".", "--json"], "0.0.0", recoveryCapture.io),
    69,
  );
  assert.deepEqual(JSON.parse(recoveryCapture.stderr.join("")), {
    error: {
      code: "node_unavailable",
      message: "The local Maia node is unavailable.",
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
  const checkout = {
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
      return Promise.resolve({
        ok: true,
        value: { items: [workspace], method: "workspace.list" },
      });
    },
    registerProject: (input) => {
      registrationInput = input;
      return Promise.resolve({
        ok: true,
        value: {
          checkout,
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
  });
  const cli = makeCli(dependencies);
  const addCapture = createIo();
  const listCapture = createIo();

  assert.equal(
    await cli(
      [
        "project",
        "add",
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
    "project.add",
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

  const exitCodes = await Promise.all(
    [
      [
        "workspace",
        "membership",
        "attach",
        "workspace_01",
        "project_02",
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
        "project_02",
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
    ].map((arguments_) => cli(arguments_, "0.0.0", createIo().io)),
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
  const cli = makeCli(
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
        "project_02",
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
      return Promise.resolve({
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
  const cli = makeCli(dependencies);

  assert.equal(
    await cli(["project", "list", "--json"], "0.0.0", jsonCapture.io),
    0,
  );
  assert.equal(requestedLimit, 2);
  assert.ok(Buffer.byteLength(jsonCapture.stdout.join(""), "utf8") <= 2048);

  const unsafeDependencies = makeDependencies({
    listProjects: () =>
      Promise.resolve({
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
    await makeCli(unsafeDependencies)(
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

void test("parses the exact W2 worktree and checkpoint command surface", async () => {
  const calls: { readonly input: unknown; readonly name: string }[] = [];
  const succeed = (name: string) => (input: unknown) => {
    calls.push({ input, name });
    return Promise.resolve({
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
  const cli = makeCli(dependencies);
  const invoke = (arguments_: readonly string[]) =>
    cli([...arguments_, "--json"], "0.0.0", createIo().io);
  const head = "a".repeat(40);
  const digest = `sha256:${"b".repeat(64)}`;

  assert.equal(
    await invoke([
      "execution",
      "worktree",
      "create",
      "project_01",
      "repository_01",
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
      "project_01",
      "repository_01",
      "/tmp/worktree",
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
  const cli = makeCli(
    makeDependencies({
      listProjectContext: (input) => {
        listInput = input;
        return Promise.resolve({
          ok: true,
          value: { items: [note], method: "project.context.list" },
        });
      },
      recordProjectContext: (input) => {
        recordInput = input;
        return Promise.resolve({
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
        return Promise.resolve({
          ok: true,
          value: { method: "project.context.show", note },
        });
      },
    }),
  );
  const recordCapture = createIo(() =>
    Promise.resolve("Prefer receipts over chat memory."),
  );
  assert.equal(
    await cli(
      [
        "project",
        "context",
        "record",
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
      ["project", "context", "list", "project_01", "--json"],
      "0.0.0",
      listCapture.io,
    ),
    0,
  );
  assert.deepEqual(listInput, {
    afterCursor: "0",
    limit: 2,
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
