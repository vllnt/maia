import { Buffer } from "node:buffer";
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

import {
  LOCAL_DEFAULT_POLICY_ID,
  LOCAL_HOST_PROFILE_ID,
  nodeApiReadyRecordSchema,
} from "@maiaos/protocol";
import { resolveCurrentLocalNodeProfileLocation } from "@maiaos/protocol/node-profile";
import { connectNodeApi } from "@maiaos/sdk/node";
import * as Predicate from "effect/Predicate";
import { afterEach, expect, it, vi } from "vitest";

import { createOrchestrationRun } from "../orchestration/index.js";
import { configureDatabase } from "../storage/schema/index.js";
import {
  createTerminal,
  terminalCreateRequestDigest,
} from "../terminal/storage/index.js";
import { builtNodeHomeEnvironment } from "../testing/built-node-environment.js";

const NODE_BIN_PATH = fileURLToPath(
  new URL("../../dist/bin/maia-node.mjs", import.meta.url),
);
const CLI_BIN_PATH = fileURLToPath(
  new URL("../../../../apps/cli/dist/bin/maia.mjs", import.meta.url),
);
/** A hang guard per step: a Node start takes 2.5 s at load 7, a deadline run 5.7 s. */
const PROCESS_DEADLINE_MS = 60_000;
/** SIGTERM cleanup must end inside vitest's 10 s hook timeout, then SIGKILL. */
const CLEANUP_DEADLINE_MS = 8000;
const PROCESS_MAX_OUTPUT_BYTES = 64 * 1024;
/** A process table with the command column reaches 70 KB on a busy machine. */
const PROCESS_TABLE_MAX_BYTES = 1024 * 1024;
/**
 * Each test starts the built Node up to three times and runs the built CLI
 * between starts. Off macOS every start verifies the managed Pi worker and
 * hashes its interpreter, so one test takes up to about 17 s idle on a Linux
 * host; this hang guard is ten times that, and each step and each
 * shutdown keeps its own.
 */
const BUILT_NODE_TEST_TIMEOUT_MS = 180_000;
const children = new Set<ChildProcess>();
const roots = new Set<string>();

vi.setConfig({ testTimeout: BUILT_NODE_TEST_TIMEOUT_MS });

type RunningNode = {
  readonly child: ChildProcess;
  readonly root: string;
  readonly stderr: () => string;
};

const withDeadline = async <TValue>(
  promise: Promise<TValue>,
  label: string,
  deadlineMs = PROCESS_DEADLINE_MS,
): Promise<TValue> => {
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`${label} exceeded its deadline.`));
    }, deadlineMs);
  });
  try {
    return await Promise.race([promise, deadline]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
};

const waitForExit = (child: ChildProcess): Promise<null | number> => {
  if (child.exitCode !== null) return Promise.resolve(child.exitCode);
  return new Promise((resolve) => {
    child.once("exit", resolve);
  });
};

const stopChild = async (child: ChildProcess): Promise<void> => {
  if (child.exitCode !== null || child.signalCode !== null) return;
  child.kill("SIGTERM");
  try {
    await withDeadline(waitForExit(child), "node cleanup", CLEANUP_DEADLINE_MS);
  } catch {
    child.kill("SIGKILL");
    await waitForExit(child);
  }
};

afterEach(async () => {
  await Promise.all([...children].map(stopChild));
  await Promise.all(
    [...roots].map((root) => rm(root, { force: true, recursive: true })),
  );
  children.clear();
  roots.clear();
});

type StartNodeOptions = {
  readonly entryPath?: string;
  readonly environment?: Readonly<NodeJS.ProcessEnv>;
};

const startNode = async (
  existingRoot?: string,
  options: StartNodeOptions = {},
): Promise<RunningNode> => {
  const root = existingRoot ?? (await mkdtemp(join(tmpdir(), "m-execution-")));
  roots.add(root);
  let stderr = "";
  const child = spawn(
    process.execPath,
    [options.entryPath ?? NODE_BIN_PATH, "--desktop", "--json"],
    {
      env: {
        ...process.env,
        ...builtNodeHomeEnvironment(join(root, "maia-home"), root),
        ...options.environment,
        ["MAIA_NODE_TEST_COOPERATIVE_PROCESS_FIXTURE"]: "1",
        ["MAIA_TEST_MODE"]: "1",
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  children.add(child);
  child.stderr?.on("data", (chunk: Buffer) => {
    if (Buffer.byteLength(stderr, "utf8") >= PROCESS_MAX_OUTPUT_BYTES) return;
    stderr += chunk.toString("utf8");
  });
  await withDeadline(
    new Promise<void>((resolve, reject) => {
      let output = "";
      const onData = (chunk: Buffer): void => {
        output += chunk.toString("utf8");
        if (Buffer.byteLength(output, "utf8") > PROCESS_MAX_OUTPUT_BYTES) {
          reject(new Error("Node readiness output exceeded its bound."));
          return;
        }
        const newline = output.indexOf("\n");
        if (newline < 0) return;
        child.stdout?.off("data", onData);
        try {
          nodeApiReadyRecordSchema.parse(JSON.parse(output.slice(0, newline)));
          resolve();
        } catch (error) {
          reject(
            error instanceof Error
              ? error
              : new Error("Node readiness was invalid."),
          );
        }
      };
      child.stdout?.on("data", onData);
      child.once("exit", (code) => {
        reject(new Error(`maia-node exited ${String(code)}: ${stderr}`));
      });
    }),
    "node readiness",
  );
  return { child, root, stderr: () => stderr };
};

const runCli = (node: RunningNode, arguments_: readonly string[]) => {
  const output = spawnSync(process.execPath, [CLI_BIN_PATH, ...arguments_], {
    encoding: "utf8",
    env: {
      ...process.env,
      ["MAIA_HOME"]: join(node.root, "maia-home"),
      ["MAIA_TEST_MODE"]: "1",
    },
    maxBuffer: PROCESS_MAX_OUTPUT_BYTES,
    timeout: PROCESS_DEADLINE_MS,
  });
  expect(output.error).toBeUndefined();
  expect(output.signal).toBeNull();
  return { code: output.status, stderr: output.stderr, stdout: output.stdout };
};

const parseJson = (text: string): unknown => JSON.parse(text.trim());

/**
 * How long a test re-sends a timed-out command for its settled state. The CLI
 * gives up at its 5 s request deadline first: the Node's 5 s command deadline
 * starts later, at launch, and the Node records `outcome_unknown` once it
 * kills the process group. A loaded host widens that gap.
 */
const SETTLE_WAIT_MS = 30_000;
const SETTLE_POLL_MS = 100;

const operationState = (value: unknown): unknown =>
  Predicate.isObject(value) &&
  Predicate.isObject(value.result) &&
  Predicate.isObject(value.result.result) &&
  Predicate.isObject(value.result.result.operation)
    ? value.result.result.operation.state
    : undefined;

/** Re-sends the same command ID until its operation is no longer running. */
const replayUntilSettled = async (
  node: RunningNode,
  arguments_: readonly string[],
  deadline = Date.now() + SETTLE_WAIT_MS,
): Promise<unknown> => {
  const replayed = runCli(node, arguments_);
  expect(replayed.code, replayed.stderr).toBe(0);
  const value = parseJson(replayed.stdout);
  if (operationState(value) !== "running" || Date.now() >= deadline)
    return value;
  await new Promise((resolve) => setTimeout(resolve, SETTLE_POLL_MS));
  return replayUntilSettled(node, arguments_, deadline);
};

type ProcessRow = {
  readonly command: string;
  readonly parent: number;
  readonly pid: number;
  readonly state: string;
};

/** The rows of `ps -axo pid=,ppid=,stat=,command=`. */
const parseProcessTable = (output: string): readonly ProcessRow[] =>
  output.split("\n").flatMap((line) => {
    const [pidText, parentText, state = "", ...words] = line
      .trim()
      .split(/\s+/u);
    const pid = Number(pidText);
    const parent = Number(parentText);
    return Number.isSafeInteger(pid) && Number.isSafeInteger(parent)
      ? [{ command: words.join(" "), parent, pid, state }]
      : [];
  });

/** Every row below `rootPid`, ordered by pid. */
const descendantRows = (
  table: readonly ProcessRow[],
  rootPid: number,
): readonly ProcessRow[] => {
  const children = new Map<number, ProcessRow[]>();
  table.forEach((row) => {
    children.set(row.parent, [...(children.get(row.parent) ?? []), row]);
  });
  const collect = (
    pending: readonly ProcessRow[],
    found: readonly ProcessRow[],
  ): readonly ProcessRow[] => {
    const [row, ...rest] = pending;
    return row === undefined
      ? found
      : collect([...rest, ...(children.get(row.pid) ?? [])], [...found, row]);
  };
  return collect(children.get(rootPid) ?? [], []).toSorted(
    (left, right) => left.pid - right.pid,
  );
};

const nodeDescendantRows = (node: RunningNode): readonly ProcessRow[] => {
  const rootPid = node.child.pid;
  if (rootPid === undefined) throw new Error("The node process ID is missing.");
  const output = spawnSync("/bin/ps", ["-axo", "pid=,ppid=,stat=,command="], {
    encoding: "utf8",
    maxBuffer: PROCESS_TABLE_MAX_BYTES,
    timeout: PROCESS_DEADLINE_MS,
  });
  expect(output.error).toBeUndefined();
  expect(output.status, output.stderr).toBe(0);
  return descendantRows(parseProcessTable(output.stdout), rootPid);
};

const nodeDescendants = (node: RunningNode): readonly number[] =>
  nodeDescendantRows(node).map((row) => row.pid);

/**
 * The Node has no process below it in one `ps` snapshot. A failure lists each
 * leftover as `pid ppid stat command`, which names the process.
 */
const expectNoProcesses = (rows: readonly ProcessRow[]): void => {
  const leftovers = rows
    .map(
      (row) =>
        `${String(row.pid)} ${String(row.parent)} ${row.state} ${row.command}`,
    )
    .join("\n");
  expect(
    rows.map((row) => row.pid),
    leftovers,
  ).toEqual([]);
};

const expectNoDescendants = (node: RunningNode): void => {
  expectNoProcesses(nodeDescendantRows(node));
};

const scriptedProcessTable = [
  "  100     1 Ss   /usr/bin/node maia-node",
  "  200   100 Z    maia-process-host-darwin-arm64",
  "  300   200 S    git worktree add /tmp/work",
  "  400     1 S    /usr/bin/unrelated --flag",
].join("\n");

it("fails with the pid, parent, state and command of a process left below the Node", () => {
  const table = parseProcessTable(scriptedProcessTable);
  const leftover = descendantRows(table, 100);
  expect(leftover.map((row) => row.pid)).toEqual([200, 300]);
  expect(() => {
    expectNoProcesses(leftover);
  }).toThrow(
    /200 100 Z maia-process-host-darwin-arm64[\s\S]*300 200 S git worktree add \/tmp\/work/u,
  );
  expect(() => {
    expectNoProcesses(descendantRows(table, 400));
  }).not.toThrow();
});

const initializeGitRepository = async (): Promise<string> => {
  const parent = await mkdtemp(join(tmpdir(), "maia-execution-repository-"));
  roots.add(parent);
  const repository = join(parent, "repository");
  await mkdir(repository, { mode: 0o700 });
  const run = (arguments_: readonly string[]): void => {
    const output = spawnSync(
      "/usr/bin/git",
      ["-C", repository, ...arguments_],
      {
        encoding: "utf8",
        maxBuffer: PROCESS_MAX_OUTPUT_BYTES,
        timeout: PROCESS_DEADLINE_MS,
      },
    );
    expect(output.error).toBeUndefined();
    expect(output.signal).toBeNull();
    expect(output.status, output.stderr).toBe(0);
  };
  run(["init", "--quiet"]);
  run(["config", "user.email", "maia@example.invalid"]);
  run(["config", "user.name", "Maia Integration"]);
  await writeFile(join(repository, "README.md"), "# execution\n", "utf8");
  run(["add", "README.md"]);
  run(["commit", "--quiet", "--message", "initial"]);
  return repository;
};

const registrationIds = (
  output: unknown,
): {
  readonly projectId: string;
  readonly repositoryId: string;
  readonly workspaceId: string;
} => {
  if (
    !Predicate.isObject(output) ||
    !Predicate.isObject(output.result) ||
    !Predicate.isObject(output.result.result) ||
    typeof output.result.result.projectId !== "string" ||
    typeof output.result.result.repositoryId !== "string" ||
    typeof output.result.result.workspaceId !== "string"
  ) {
    throw new TypeError("The execution test registration result is invalid.");
  }
  return {
    projectId: output.result.result.projectId,
    repositoryId: output.result.result.repositoryId,
    workspaceId: output.result.result.workspaceId,
  };
};

const workspaceIdFromRegistration = (output: unknown): string => {
  if (
    !Predicate.isObject(output) ||
    !Predicate.isObject(output.result) ||
    !Predicate.isObject(output.result.result) ||
    typeof output.result.result.workspaceId !== "string"
  ) {
    throw new TypeError("The execution test workspace result is invalid.");
  }
  return output.result.result.workspaceId;
};

it("runs the release-disabled W2 worktree surface through built CLI, SDK, IPC, node, and system Git", async () => {
  const node = await startNode();
  const repository = await initializeGitRepository();
  const revision = spawnSync(
    "/usr/bin/git",
    ["-C", repository, "rev-parse", "HEAD"],
    {
      encoding: "utf8",
      maxBuffer: PROCESS_MAX_OUTPUT_BYTES,
      timeout: PROCESS_DEADLINE_MS,
    },
  );
  expect(revision.status, revision.stderr).toBe(0);
  const registered = runCli(node, [
    "project",
    "register",
    repository,
    "--command-id",
    "command_worktree_project",
    "--json",
  ]);
  expect(registered.code, registered.stderr).toBe(0);
  const ids = registrationIds(parseJson(registered.stdout));
  const created = runCli(node, [
    "execution",
    "worktree",
    "create",
    "--project",
    ids.projectId,
    "--repository",
    ids.repositoryId,
    "--base",
    revision.stdout.trim(),
    "--expected-project-revision",
    "1",
    "--command-id",
    "command_worktree_create_built",
    "--json",
  ]);
  expect(created.code, created.stderr).toBe(0);
  const createdOutput = parseJson(created.stdout);
  if (
    !Predicate.isObject(createdOutput) ||
    !Predicate.isObject(createdOutput.result) ||
    !Predicate.isObject(createdOutput.result.result) ||
    !Predicate.isObject(createdOutput.result.result.workspace) ||
    typeof createdOutput.result.result.workspace.id !== "string"
  ) {
    throw new TypeError("The built worktree creation result is invalid.");
  }
  const workspaceId = createdOutput.result.result.workspace.id;
  const connection = await connectNodeApi({
    profile: "default",
    runtimeRootOverride: node.root,
  });
  const status = await connection.client.showExecutionWorktreeStatus(
    { workspaceId },
    { messageId: "request_worktree_status_built" },
  );
  expect(status).toMatchObject({
    latestOperation: { state: "succeeded" },
    trust: "trusted_worktree",
    workspace: { id: workspaceId, state: "ready" },
  });
  if (status.instance === undefined)
    throw new Error("Worktree instance missing.");
  const checkpointCreated = runCli(node, [
    "execution",
    "checkpoint",
    "create",
    "--instance",
    status.instance.id,
    "--expected-instance-revision",
    status.instance.revision,
    "--command-id",
    "command_worktree_checkpoint_built",
    "--json",
  ]);
  expect(checkpointCreated.code, checkpointCreated.stderr).toBe(0);
  const checkpointOutput = parseJson(checkpointCreated.stdout);
  if (
    !Predicate.isObject(checkpointOutput) ||
    !Predicate.isObject(checkpointOutput.result) ||
    !Predicate.isObject(checkpointOutput.result.result) ||
    !Predicate.isObject(checkpointOutput.result.result.checkpoint) ||
    typeof checkpointOutput.result.result.checkpoint.id !== "string"
  ) {
    throw new TypeError("The built checkpoint result is invalid.");
  }
  const checkpointId = checkpointOutput.result.result.checkpoint.id;
  await expect(
    connection.client.showExecutionCheckpoint(
      { checkpointId },
      { messageId: "request_worktree_checkpoint_show_built" },
    ),
  ).resolves.toMatchObject({ checkpoint: { id: checkpointId } });
  const planCli = runCli(node, [
    "execution",
    "worktree",
    "remove",
    "plan",
    workspaceId,
    "--json",
  ]);
  expect(planCli.code, planCli.stderr).toBe(0);
  const plan = await connection.client.planExecutionWorktreeRemove(
    { workspaceId },
    { messageId: "request_worktree_plan_built" },
  );
  expect(plan.plan.eligible).toBe(true);
  const removed = await connection.client.removeExecutionWorktree(
    {
      commandId: "command_worktree_remove_built",
      expectedWorkspaceRevision: plan.plan.workspaceRevision,
      planDigest: plan.plan.digest,
      planId: plan.plan.id,
      workspaceId,
    },
    { messageId: "request_worktree_remove_built" },
  );
  expect(removed.operation).toMatchObject({
    cleanup: "clean",
    state: "succeeded",
  });
  expectNoDescendants(node);
  expect(ids.workspaceId).not.toBe(workspaceId);
});

it("persists unavailable execution selection across built CLI, SDK, and restart", async () => {
  const node = await startNode();
  const repository = await initializeGitRepository();
  const registered = runCli(node, [
    "project",
    "register",
    repository,
    "--command-id",
    "command_execution_project",
    "--json",
  ]);
  expect(registered.code, registered.stderr).toBe(0);
  const workspaceId = workspaceIdFromRegistration(parseJson(registered.stdout));

  const catalog = runCli(node, ["execution", "catalog", "show", "--json"]);
  expect(catalog.code, catalog.stderr).toBe(0);
  expect(parseJson(catalog.stdout)).toMatchObject({
    result: {
      command: "execution.catalog",
      result: {
        defaultPolicyId: LOCAL_DEFAULT_POLICY_ID,
        profiles: [{ id: LOCAL_HOST_PROFILE_ID }],
        providers: [{ binding: "unavailable" }],
      },
    },
  });

  const connection = await connectNodeApi({
    profile: "default",
    runtimeRootOverride: node.root,
  });
  const client = connection.client;
  const initial = await client.showWorkspaceExecution(
    { workspaceId },
    { messageId: "request_execution_initial" },
  );
  expect(initial).toMatchObject({
    resolution: {
      reason: "local_provider_unbound",
      source: "node-default",
      status: "unavailable",
    },
    workspace: { revision: "1" },
  });
  expect(initial.binding).toBeUndefined();
  const parameters = {
    commandId: "command_execution_set",
    expectedRevision: "1",
    operation: "set" as const,
    selection: { id: LOCAL_HOST_PROFILE_ID, kind: "profile" as const },
    workspaceId,
  };
  const configured = await client.configureWorkspaceExecution(parameters, {
    messageId: "request_execution_set",
  });
  expect(configured).toMatchObject({
    binding: { selection: parameters.selection },
    delivery: "new",
    resolution: { source: "workspace", status: "unavailable" },
    workspace: { revision: "2" },
  });
  await expect(
    client.configureWorkspaceExecution(parameters, {
      messageId: "request_execution_set_duplicate",
    }),
  ).resolves.toMatchObject({
    delivery: "duplicate",
    receipt: { receiptId: configured.receipt.receiptId },
    workspace: { revision: "2" },
  });
  await expect(
    client.configureWorkspaceExecution(
      { ...parameters, commandId: "command_execution_stale" },
      { messageId: "request_execution_stale" },
    ),
  ).rejects.toMatchObject({
    code: "remote_error",
    remoteError: { code: "storage_conflict" },
  });

  const bound = await client.showWorkspaceExecution(
    { workspaceId },
    { messageId: "request_execution_bound" },
  );
  if (bound.instance === undefined) throw new Error("Expected bound instance.");
  const createdSession = await client.createSession(
    {
      commandId: "command_execution_placement_session",
      expectedRevision: "0",
      workspaceId,
    },
    { messageId: "request_execution_placement_session" },
  );
  const descendantsBeforePlacement = nodeDescendants(node);
  await expect(
    client.createExecutionPlacement(
      {
        commandId: "command_execution_placement_stale_owner",
        expectedFencingEpoch: "0",
        expectedInstanceRevision: bound.instance.revision,
        expectedPlacementRevision: "0",
        expectedSessionRevision: "999",
        expectedWorkspaceRevision: createdSession.session.workspaceRevision,
        instanceId: bound.instance.id,
        sessionId: createdSession.session.id,
      },
      { messageId: "request_execution_placement_stale_owner" },
    ),
  ).rejects.toMatchObject({
    code: "remote_error",
    remoteError: { code: "storage_conflict" },
  });
  const placementArguments = [
    "execution",
    "placement",
    "create",
    "--session",
    createdSession.session.id,
    "--instance",
    bound.instance.id,
    "--expected-session-revision",
    createdSession.session.revision,
    "--expected-workspace-revision",
    createdSession.session.workspaceRevision,
    "--expected-instance-revision",
    bound.instance.revision,
    "--command-id",
    "command_execution_placement_create",
    "--json",
  ];
  const placed = runCli(node, placementArguments);
  expect(placed.code, placed.stderr).toBe(0);
  const placedOutput = parseJson(placed.stdout);
  expect(placedOutput).toMatchObject({
    result: {
      command: "execution.placement.create",
      result: {
        delivery: "new",
        placement: {
          authority: { status: "unavailable" },
          fencingEpoch: "1",
          instanceId: bound.instance.id,
          kind: "session",
          lease: { status: "unavailable" },
          revision: "1",
          sessionId: createdSession.session.id,
        },
      },
    },
  });
  expect(runCli(node, placementArguments).stdout).toContain('"duplicate"');
  expect(nodeDescendants(node)).toEqual(descendantsBeforePlacement);
  await expect(
    client.showExecutionPlacement(
      { kind: "session", ownerId: createdSession.session.id },
      { messageId: "request_execution_placement_show" },
    ),
  ).resolves.toMatchObject({
    placement: {
      fencingEpoch: "1",
      instanceId: bound.instance.id,
      revision: "1",
    },
  });

  const competingSession = await client.createSession(
    {
      commandId: "command_execution_placement_competing_session",
      expectedRevision: "0",
      workspaceId,
    },
    { messageId: "request_execution_placement_competing_session" },
  );
  const competingClaim = runCli(node, [
    "execution",
    "placement",
    "create",
    "--session",
    competingSession.session.id,
    "--instance",
    bound.instance.id,
    "--expected-session-revision",
    competingSession.session.revision,
    "--expected-workspace-revision",
    competingSession.session.workspaceRevision,
    "--expected-instance-revision",
    bound.instance.revision,
    "--command-id",
    "command_execution_placement_competing_claim",
    "--json",
  ]);
  expect(competingClaim.code).not.toBe(0);
  expect(parseJson(competingClaim.stderr)).toMatchObject({
    error: { code: "storage_conflict" },
    ok: false,
  });
  expect(nodeDescendants(node)).toEqual(descendantsBeforePlacement);

  await client.shutdown({ messageId: "request_execution_shutdown" });
  expect(await withDeadline(waitForExit(node.child), "node shutdown")).toBe(0);
  const restarted = await startNode(node.root);
  const restartedConnection = await connectNodeApi({
    profile: "default",
    runtimeRootOverride: restarted.root,
  });
  const restartedClient = restartedConnection.client;
  await expect(
    restartedClient.showWorkspaceExecution(
      { workspaceId },
      { messageId: "request_execution_after_restart" },
    ),
  ).resolves.toMatchObject({
    binding: { selection: parameters.selection },
    resolution: { source: "workspace", status: "unavailable" },
    workspace: { revision: "2" },
  });

  await expect(
    restartedClient.showExecutionPlacement(
      { kind: "session", ownerId: createdSession.session.id },
      { messageId: "request_execution_placement_after_restart" },
    ),
  ).resolves.toMatchObject({
    placement: {
      fencingEpoch: "1",
      instanceId: bound.instance.id,
      revision: "1",
    },
  });

  const cleared = runCli(restarted, [
    "workspace",
    "execution",
    "clear",
    workspaceId,
    "--expected-revision",
    "2",
    "--command-id",
    "command_execution_clear",
    "--json",
  ]);
  expect(cleared.code, cleared.stderr).toBe(0);
  expect(parseJson(cleared.stdout)).toMatchObject({
    result: {
      command: "workspace.execution.configure",
      result: {
        delivery: "new",
        resolution: { source: "node-default", status: "unavailable" },
        workspaceId,
        workspaceRevision: "3",
      },
    },
  });
  const clearedState = await restartedClient.showWorkspaceExecution(
    { workspaceId },
    { messageId: "request_execution_cleared" },
  );
  expect(clearedState).toMatchObject({
    resolution: { source: "node-default", status: "unavailable" },
    workspace: { revision: "3" },
  });
  expect(clearedState.binding).toBeUndefined();
  await restartedClient.shutdown({ messageId: "request_execution_shutdown_2" });
  expect(
    await withDeadline(waitForExit(restarted.child), "node shutdown"),
  ).toBe(0);
});

it("places one built Attempt with replay, restart, and no process effect", async () => {
  const node = await startNode();
  const repository = await initializeGitRepository();
  const registered = runCli(node, [
    "project",
    "register",
    repository,
    "--command-id",
    "command_attempt_placement_project",
    "--json",
  ]);
  expect(registered.code, registered.stderr).toBe(0);
  const workspaceId = workspaceIdFromRegistration(parseJson(registered.stdout));
  const connection = await connectNodeApi({
    profile: "default",
    runtimeRootOverride: node.root,
  });
  await connection.client.configureWorkspaceExecution(
    {
      commandId: "command_attempt_placement_bind",
      expectedRevision: "1",
      operation: "set",
      selection: { id: LOCAL_HOST_PROFILE_ID, kind: "profile" },
      workspaceId,
    },
    { messageId: "request_attempt_placement_bind" },
  );
  const bound = await connection.client.showWorkspaceExecution(
    { workspaceId },
    { messageId: "request_attempt_placement_bound" },
  );
  if (bound.instance === undefined)
    throw new Error("Expected an Attempt placement instance.");
  const instance = bound.instance;
  await connection.client.shutdown({
    messageId: "request_attempt_placement_seed_shutdown",
  });
  expect(await withDeadline(waitForExit(node.child), "node shutdown")).toBe(0);

  const location = resolveCurrentLocalNodeProfileLocation({
    profile: "default",
    runtimeRootOverride: node.root,
  });
  const database = new DatabaseSync(
    join(location.runtimeDirectory, "maia.sqlite"),
  );
  configureDatabase(database);
  const recordedAt = "2026-08-21T18:00:00.000Z";
  const terminalParameters = {
    commandId: "command_attempt_placement_terminal",
    expectedRevision: "0",
    workspaceId,
  } as const;
  const terminal = createTerminal(
    database,
    {
      actorId: "actor_local_user",
      parameters: terminalParameters,
      platform: "darwin",
      requestDigest: terminalCreateRequestDigest(terminalParameters),
    },
    recordedAt,
  ).terminal;
  const runParameters = {
    commandId: "command_attempt_placement_run",
    expectedRevision: "0" as const,
    graph: {
      dispatchTaskKey: "leaf",
      rootTaskKey: "root",
      tasks: [
        { clientKey: "root", dependsOn: ["leaf"], objective: "root" },
        { clientKey: "leaf", dependsOn: [], objective: "leaf" },
      ],
    },
    terminalId: terminal.id,
    workspaceId,
  };
  const aggregate = createOrchestrationRun(
    database,
    {
      actorId: "actor_local_user",
      parameters: runParameters,
      requestDigest: createHash("sha256")
        .update(JSON.stringify(runParameters))
        .digest("hex"),
    },
    recordedAt,
  ).aggregate;
  database.close();

  const restarted = await startNode(node.root);
  const descendantsBeforePlacement = nodeDescendants(restarted);
  const placementArguments = [
    "execution",
    "placement",
    "create",
    "--attempt",
    aggregate.attempt.id,
    "--run",
    aggregate.run.id,
    "--task",
    aggregate.attempt.taskId,
    "--instance",
    instance.id,
    "--expected-attempt-revision",
    aggregate.attempt.revision,
    "--expected-workspace-revision",
    bound.workspace.revision,
    "--expected-instance-revision",
    instance.revision,
    "--command-id",
    "command_attempt_placement_create",
    "--json",
  ];
  const placed = runCli(restarted, placementArguments);
  expect(placed.code, placed.stderr).toBe(0);
  expect(parseJson(placed.stdout)).toMatchObject({
    result: {
      command: "execution.placement.create",
      result: {
        delivery: "new",
        placement: {
          attemptId: aggregate.attempt.id,
          fencingEpoch: "1",
          kind: "attempt",
          revision: "1",
        },
      },
    },
  });
  expect(runCli(restarted, placementArguments).stdout).toContain('"duplicate"');
  expect(nodeDescendants(restarted)).toEqual(descendantsBeforePlacement);
  const restartedConnection = await connectNodeApi({
    profile: "default",
    runtimeRootOverride: restarted.root,
  });
  await expect(
    restartedConnection.client.showExecutionPlacement(
      { kind: "attempt", ownerId: aggregate.attempt.id },
      { messageId: "request_attempt_placement_show" },
    ),
  ).resolves.toMatchObject({
    placement: {
      attemptId: aggregate.attempt.id,
      instanceId: instance.id,
    },
  });
  await restartedConnection.client.shutdown({
    messageId: "request_attempt_placement_restart_shutdown",
  });
  expect(
    await withDeadline(waitForExit(restarted.child), "node shutdown"),
  ).toBe(0);

  const finalNode = await startNode(restarted.root);
  const finalConnection = await connectNodeApi({
    profile: "default",
    runtimeRootOverride: finalNode.root,
  });
  await expect(
    finalConnection.client.showExecutionPlacement(
      { kind: "attempt", ownerId: aggregate.attempt.id },
      { messageId: "request_attempt_placement_after_restart" },
    ),
  ).resolves.toMatchObject({
    placement: { fencingEpoch: "1", revision: "1" },
  });
  await finalConnection.client.shutdown({
    messageId: "request_attempt_placement_final_shutdown",
  });
  expect(
    await withDeadline(waitForExit(finalNode.child), "node shutdown"),
  ).toBe(0);
});

it("rejects a symlink-replaced registered folder before bind mutation", async () => {
  const node = await startNode();
  const repository = await initializeGitRepository();
  const registered = runCli(node, [
    "project",
    "register",
    repository,
    "--command-id",
    "command_execution_replacement_project",
    "--json",
  ]);
  expect(registered.code, registered.stderr).toBe(0);
  const workspaceId = workspaceIdFromRegistration(parseJson(registered.stdout));
  const moved = `${repository}-moved`;
  await rename(repository, moved);
  await symlink(moved, repository, "dir");

  const rejected = runCli(node, [
    "workspace",
    "execution",
    "set",
    workspaceId,
    "--execution-profile",
    LOCAL_HOST_PROFILE_ID,
    "--expected-revision",
    "1",
    "--command-id",
    "command_execution_replacement_bind",
    "--json",
  ]);
  expect(rejected.code, rejected.stderr).not.toBe(0);
  expect(parseJson(rejected.stderr)).toMatchObject({
    error: { code: "repository_invalid" },
    ok: false,
  });

  const shown = runCli(node, [
    "workspace",
    "execution",
    "show",
    workspaceId,
    "--json",
  ]);
  expect(shown.code, shown.stderr).toBe(0);
  expect(parseJson(shown.stdout)).toMatchObject({
    result: { result: { workspace: { revision: "1" } } },
  });
  expect(parseJson(shown.stdout)).not.toHaveProperty("result.result.instance");

  const connection = await connectNodeApi({
    profile: "default",
    runtimeRootOverride: node.root,
  });
  await connection.client.shutdown({
    messageId: "request_execution_replacement_shutdown",
  });
  expect(await withDeadline(waitForExit(node.child), "node shutdown")).toBe(0);
});

it.skipIf(process.platform !== "linux")(
  "runs one release-disabled managed command with replay and sentinel preservation",
  async () => {
    const root = await mkdtemp(join(tmpdir(), "m-exec-cmd-"));
    roots.add(root);
    const driver = join(root, "execution-driver.mjs");
    const secret = "must-not-enter-execution-command";
    await writeFile(
      driver,
      `import { spawn } from "node:child_process";
import { appendFileSync } from "node:fs";
import { join } from "node:path";
const keys = Object.keys(process.env).sort();
if (JSON.stringify(keys) !== JSON.stringify(["LANG", "LC_ALL", "NO_COLOR", "PATH"])) process.exit(2);
const hang = process.argv.includes("--hang");
appendFileSync(join(import.meta.dirname, "driver-starts.log"), hang ? "hang\\n" : "ok\\n");
const delay = hang ? 30_000 : 50;
const child = spawn(process.execPath, ["-e", \`setTimeout(() => process.exit(0), \${delay})\`], { stdio: "ignore" });
child.once("exit", (code) => { if (code === 0) process.stdout.write("ok\\n"); else process.exit(3); });
`,
      { encoding: "utf8", mode: 0o700 },
    );
    const node = await startNode(root, {
      environment: {
        ["MAIA_NODE_TEST_EXECUTION_COMMAND"]: "1",
        ["MAIA_NODE_TEST_EXECUTION_DRIVER"]: driver,
        ["MAIA_NODE_TEST_SECRET"]: secret,
      },
    });
    const sentinel = spawn("/bin/sleep", ["infinity"], { stdio: "ignore" });
    children.add(sentinel);
    const repository = await initializeGitRepository();
    const registered = runCli(node, [
      "project",
      "register",
      repository,
      "--command-id",
      "command_execution_run_project",
      "--json",
    ]);
    expect(registered.code, registered.stderr).toBe(0);
    const workspaceId = workspaceIdFromRegistration(
      parseJson(registered.stdout),
    );
    const configured = runCli(node, [
      "workspace",
      "execution",
      "set",
      workspaceId,
      "--execution-profile",
      LOCAL_HOST_PROFILE_ID,
      "--expected-revision",
      "1",
      "--command-id",
      "command_execution_run_bind",
      "--json",
    ]);
    expect(configured.code, configured.stderr).toBe(0);
    const shown = runCli(node, [
      "workspace",
      "execution",
      "show",
      workspaceId,
      "--json",
    ]);
    const shownValue = parseJson(shown.stdout);
    const instance =
      Predicate.isObject(shownValue) &&
      Predicate.isObject(shownValue.result) &&
      Predicate.isObject(shownValue.result.result) &&
      Predicate.isObject(shownValue.result.result.instance)
        ? shownValue.result.result.instance
        : undefined;
    expect(instance).toMatchObject({ revision: "1", state: "folder-bound" });
    const instanceId = instance?.id;
    if (typeof instanceId !== "string") throw new Error("Instance missing.");
    const descendantsBefore = nodeDescendants(node);
    const rejected = runCli(node, [
      "execution",
      "command",
      "run",
      instanceId,
      "--expected-revision",
      "1",
      "--command-id",
      "command_execution_run_rejected",
      "--json",
      "--",
      "node",
    ]);
    expect(rejected.code).not.toBe(0);
    expect(parseJson(rejected.stderr)).toMatchObject({
      error: { code: "invalid_argument" },
      ok: false,
    });
    expect(nodeDescendants(node)).toEqual(descendantsBefore);

    const commandArguments = [
      "execution",
      "command",
      "run",
      instanceId,
      "--expected-revision",
      "1",
      "--command-id",
      "command_execution_run_01",
      "--json",
      "--",
      process.execPath,
      driver,
    ];
    const executed = runCli(node, commandArguments);
    expect(executed.code, executed.stderr).toBe(0);
    expect(parseJson(executed.stdout)).toMatchObject({
      result: {
        command: "execution.command.run",
        result: {
          operation: {
            cleanup: "clean",
            state: "succeeded",
            stdoutBase64: Buffer.from("ok\n", "utf8").toString("base64"),
          },
        },
      },
    });
    expect(executed.stdout).not.toContain(secret);
    expect(executed.stderr).not.toContain(secret);
    expect(nodeDescendants(node)).toEqual(descendantsBefore);
    expect(sentinel.exitCode).toBeNull();

    const deadlineArguments = [
      "execution",
      "command",
      "run",
      instanceId,
      "--expected-revision",
      "4",
      "--command-id",
      "command_execution_run_deadline",
      "--json",
      "--",
      process.execPath,
      driver,
      "--hang",
    ];
    const interrupted = runCli(node, deadlineArguments);
    expect(interrupted.code).toBe(76);
    expect(parseJson(interrupted.stderr)).toMatchObject({
      error: { code: "outcome_unknown" },
      ok: false,
    });
    expect(interrupted.stdout).not.toContain(secret);
    expect(interrupted.stderr).not.toContain(secret);
    const interruptedRecovered = await replayUntilSettled(
      node,
      deadlineArguments,
    );
    expect(interruptedRecovered).toMatchObject({
      result: {
        result: {
          delivery: "duplicate",
          operation: { cleanup: "unknown", state: "outcome_unknown" },
        },
      },
    });
    const settledReplay = runCli(node, deadlineArguments);
    expect(settledReplay.code, settledReplay.stderr).toBe(0);
    expect(parseJson(settledReplay.stdout)).toEqual(interruptedRecovered);
    const driverStarts = join(root, "driver-starts.log");
    expect(await readFile(driverStarts, "utf8")).toBe("ok\nhang\n");
    expect(nodeDescendants(node)).toEqual(descendantsBefore);
    expect(sentinel.exitCode).toBeNull();

    const connection = await connectNodeApi({
      profile: "default",
      runtimeRootOverride: root,
    });
    await connection.client.shutdown({
      messageId: "request_execution_run_shutdown",
    });
    expect(await withDeadline(waitForExit(node.child), "node shutdown")).toBe(
      0,
    );
    const restarted = await startNode(root, {
      environment: {
        ["MAIA_NODE_TEST_EXECUTION_COMMAND"]: "1",
        ["MAIA_NODE_TEST_EXECUTION_DRIVER"]: driver,
        ["MAIA_NODE_TEST_SECRET"]: secret,
      },
    });
    const replay = runCli(restarted, commandArguments);
    expect(replay.code, replay.stderr).toBe(0);
    expect(parseJson(replay.stdout)).toMatchObject({
      result: {
        result: { delivery: "duplicate", operation: { state: "succeeded" } },
      },
    });
    const interruptedReplay = runCli(restarted, deadlineArguments);
    expect(interruptedReplay.code, interruptedReplay.stderr).toBe(0);
    expect(parseJson(interruptedReplay.stdout)).toMatchObject({
      result: {
        result: {
          delivery: "duplicate",
          operation: { cleanup: "unknown", state: "outcome_unknown" },
        },
      },
    });
    expectNoDescendants(restarted);
    expect(await readFile(driverStarts, "utf8")).toBe("ok\nhang\n");
    expect(sentinel.exitCode).toBeNull();
    const restartedConnection = await connectNodeApi({
      profile: "default",
      runtimeRootOverride: root,
    });
    await restartedConnection.client.shutdown({
      messageId: "request_execution_run_restart_shutdown",
    });
    expect(
      await withDeadline(waitForExit(restarted.child), "node shutdown"),
    ).toBe(0);
  },
);

it("reads one bounded registered file with denial and restart replay", async () => {
  const secret = "must-not-enter-file-read";
  const node = await startNode(undefined, {
    environment: {
      ["MAIA_NODE_TEST_EXECUTION_COMMAND"]: "1",
      ["MAIA_NODE_TEST_SECRET"]: secret,
    },
  });
  const repository = await initializeGitRepository();
  const registered = runCli(node, [
    "project",
    "register",
    repository,
    "--command-id",
    "command_file_read_project",
    "--json",
  ]);
  expect(registered.code, registered.stderr).toBe(0);
  const workspaceId = workspaceIdFromRegistration(parseJson(registered.stdout));
  const configured = runCli(node, [
    "workspace",
    "execution",
    "set",
    workspaceId,
    "--execution-profile",
    LOCAL_HOST_PROFILE_ID,
    "--expected-revision",
    "1",
    "--command-id",
    "command_file_read_bind",
    "--json",
  ]);
  expect(configured.code, configured.stderr).toBe(0);
  const shown = runCli(node, [
    "workspace",
    "execution",
    "show",
    workspaceId,
    "--json",
  ]);
  const shownOutput = parseJson(shown.stdout);
  const instanceId =
    Predicate.isObject(shownOutput) &&
    Predicate.isObject(shownOutput.result) &&
    Predicate.isObject(shownOutput.result.result) &&
    Predicate.isObject(shownOutput.result.result.instance) &&
    typeof shownOutput.result.result.instance.id === "string"
      ? shownOutput.result.result.instance.id
      : undefined;
  if (instanceId === undefined) throw new Error("Instance missing.");

  const readArguments = [
    "execution",
    "file",
    "read",
    instanceId,
    "README.md",
    "--expected-revision",
    "1",
    "--command-id",
    "command_file_read_01",
    "--json",
  ];
  const connection = await connectNodeApi({
    profile: "default",
    runtimeRootOverride: node.root,
  });
  await expect(
    connection.client.readExecutionFile(
      {
        commandId: "command_file_read_01",
        expectedRevision: "1",
        instanceId,
        relativePath: "README.md",
      },
      { messageId: "request_file_read_sdk" },
    ),
  ).resolves.toMatchObject({ operation: { state: "succeeded" } });
  const read = runCli(node, readArguments);
  expect(read.code, `${read.stderr}\n${node.stderr()}`).toBe(0);
  const expectedBytes = Buffer.from("# execution\n", "utf8");
  expect(parseJson(read.stdout)).toMatchObject({
    result: {
      command: "execution.file.read",
      result: {
        operation: {
          byteLength: expectedBytes.byteLength,
          bytesBase64: expectedBytes.toString("base64"),
          contentDigest:
            "sha256:c59473730463988389125d2beaf21e5e56fc8826436d8ae981ea8b8576019bd0",
          state: "succeeded",
        },
      },
    },
  });
  expect(read.stdout).not.toContain(repository);
  expect(read.stdout).not.toContain(secret);
  expect(read.stderr).not.toContain(secret);

  await symlink("README.md", join(repository, "linked.md"));
  const deniedArguments = [
    "execution",
    "file",
    "read",
    instanceId,
    "linked.md",
    "--expected-revision",
    "4",
    "--command-id",
    "command_file_read_symlink",
    "--json",
  ];
  const denied = runCli(node, deniedArguments);
  expect(denied.code, denied.stderr).toBe(0);
  expect(parseJson(denied.stdout)).toMatchObject({
    result: {
      result: {
        operation: { failure: "path_invalid", state: "failed" },
      },
    },
  });
  expect(denied.stdout).not.toContain(repository);
  expect(denied.stdout).not.toContain(secret);

  await connection.client.shutdown({
    messageId: "request_file_read_shutdown",
  });
  expect(await withDeadline(waitForExit(node.child), "node shutdown")).toBe(0);

  const restarted = await startNode(node.root, {
    environment: {
      ["MAIA_NODE_TEST_EXECUTION_COMMAND"]: "1",
      ["MAIA_NODE_TEST_SECRET"]: secret,
    },
  });
  const replay = runCli(restarted, readArguments);
  expect(replay.code, replay.stderr).toBe(0);
  expect(parseJson(replay.stdout)).toMatchObject({
    result: {
      result: { delivery: "duplicate", operation: { state: "succeeded" } },
    },
  });
  const deniedReplay = runCli(restarted, deniedArguments);
  expect(deniedReplay.code, deniedReplay.stderr).toBe(0);
  expect(parseJson(deniedReplay.stdout)).toMatchObject({
    result: {
      result: { delivery: "duplicate", operation: { state: "failed" } },
    },
  });
  const restartedConnection = await connectNodeApi({
    profile: "default",
    runtimeRootOverride: node.root,
  });
  await restartedConnection.client.shutdown({
    messageId: "request_file_read_restart_shutdown",
  });
  expect(
    await withDeadline(waitForExit(restarted.child), "node shutdown"),
  ).toBe(0);
});

it("projects one folder-bound instance after execution selection", async () => {
  const node = await startNode();
  const repository = await initializeGitRepository();
  const registered = runCli(node, [
    "project",
    "register",
    repository,
    "--command-id",
    "command_execution_instance_project",
    "--json",
  ]);
  expect(registered.code, registered.stderr).toBe(0);
  const workspaceId = workspaceIdFromRegistration(parseJson(registered.stdout));

  const before = runCli(node, [
    "workspace",
    "execution",
    "show",
    workspaceId,
    "--json",
  ]);
  expect(before.code, before.stderr).toBe(0);
  expect(parseJson(before.stdout)).not.toHaveProperty("result.result.instance");
  const descendantsBeforeBind = nodeDescendants(node);

  const configured = runCli(node, [
    "workspace",
    "execution",
    "set",
    workspaceId,
    "--execution-profile",
    LOCAL_HOST_PROFILE_ID,
    "--expected-revision",
    "1",
    "--command-id",
    "command_execution_instance_bind",
    "--json",
  ]);
  expect(configured.code, configured.stderr).toBe(0);
  expect(nodeDescendants(node)).toEqual(descendantsBeforeBind);

  const after = runCli(node, [
    "workspace",
    "execution",
    "show",
    workspaceId,
    "--json",
  ]);
  expect(after.code, after.stderr).toBe(0);
  const afterOutput = parseJson(after.stdout);
  expect(afterOutput).toMatchObject({
    result: {
      command: "workspace.execution.show",
      result: {
        instance: {
          id: expect.stringMatching(/^exec_/u),
          state: "folder-bound",
          workspaceId,
        },
      },
    },
  });
  expect(after.stdout).not.toContain(repository);
  const instanceId =
    Predicate.isObject(afterOutput) &&
    Predicate.isObject(afterOutput.result) &&
    Predicate.isObject(afterOutput.result.result) &&
    Predicate.isObject(afterOutput.result.result.instance) &&
    typeof afterOutput.result.result.instance.id === "string"
      ? afterOutput.result.result.instance.id
      : undefined;
  expect(instanceId).toEqual(expect.stringMatching(/^exec_/u));

  const connection = await connectNodeApi({
    profile: "default",
    runtimeRootOverride: node.root,
  });
  await expect(
    connection.client.showWorkspaceExecution(
      { workspaceId },
      { messageId: "request_execution_instance_show" },
    ),
  ).resolves.toMatchObject({
    instance: { state: "folder-bound", workspaceId },
  });
  await connection.client.shutdown({
    messageId: "request_execution_instance_shutdown",
  });
  expect(await withDeadline(waitForExit(node.child), "node shutdown")).toBe(0);

  const restarted = await startNode(node.root);
  const restartedShow = runCli(restarted, [
    "workspace",
    "execution",
    "show",
    workspaceId,
    "--json",
  ]);
  expect(restartedShow.code, restartedShow.stderr).toBe(0);
  expect(parseJson(restartedShow.stdout)).toMatchObject({
    result: {
      result: { instance: { id: instanceId, state: "folder-bound" } },
    },
  });
  const restartedConnection = await connectNodeApi({
    profile: "default",
    runtimeRootOverride: restarted.root,
  });
  await restartedConnection.client.shutdown({
    messageId: "request_execution_instance_restart_shutdown",
  });
  expect(
    await withDeadline(waitForExit(restarted.child), "node shutdown"),
  ).toBe(0);
});
