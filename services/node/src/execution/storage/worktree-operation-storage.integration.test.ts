import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  lstat,
  mkdir,
  mkdtemp,
  realpath,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

import { nodeApiReadyRecordSchema } from "@maiaos/protocol";
import { resolveCurrentLocalNodeProfileLocation } from "@maiaos/protocol/node-profile";
import { connectNodeApi } from "@maiaos/sdk/node";
import * as Predicate from "effect/Predicate";
import { afterEach, expect, it } from "vitest";

import { configureDatabase } from "../../storage/schema/index.js";
import { builtNodeHeadroomEnvironment } from "../../testing/built-node-environment.js";

import {
  claimPreparedExecutionWorktreeOperation,
  prepareExecutionWorktreeCreate,
  readExecutionWorktreeLaunch,
  settleExecutionWorktreeOperation,
} from "./worktree-operation-storage.js";

const NODE_BIN_PATH = fileURLToPath(
  new URL("../../../dist/bin/maia-node.mjs", import.meta.url),
);
const CLI_BIN_PATH = fileURLToPath(
  new URL("../../../../../apps/cli/dist/bin/maia.mjs", import.meta.url),
);
const PROCESS_DEADLINE_MS = 8000;
const PROCESS_MAX_OUTPUT_BYTES = 64 * 1024;
const SECRET = "must-not-enter-w2-lifecycle";
const children = new Set<ChildProcess>();
const roots = new Set<string>();

type RunningNode = {
  readonly child: ChildProcess;
  readonly root: string;
};

const withDeadline = async <TValue>(
  promise: Promise<TValue>,
  label: string,
): Promise<TValue> => {
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`${label} exceeded its deadline.`));
    }, PROCESS_DEADLINE_MS);
  });
  try {
    return await Promise.race([promise, deadline]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
};

const waitForExit = (child: ChildProcess): Promise<null | number> =>
  child.exitCode === null
    ? new Promise((resolve) => {
        child.once("exit", resolve);
      })
    : Promise.resolve(child.exitCode);

const stopChild = async (child: ChildProcess): Promise<void> => {
  if (child.exitCode !== null || child.signalCode !== null) return;
  child.kill("SIGTERM");
  try {
    await withDeadline(waitForExit(child), "node cleanup");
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

const startNode = async (existingRoot?: string): Promise<RunningNode> => {
  const root = existingRoot ?? (await mkdtemp(join(tmpdir(), "m-w2-life-")));
  roots.add(root);
  const child = spawn(
    process.execPath,
    [NODE_BIN_PATH, "--desktop", "--json"],
    {
      env: {
        ...process.env,
        ...builtNodeHeadroomEnvironment,
        ["MAIA_NODE_COMPILE_CACHE"]: "0",
        ["MAIA_NODE_TEST_COOPERATIVE_PROCESS_FIXTURE"]: "1",
        ["MAIA_NODE_TEST_MODE"]: "1",
        ["MAIA_NODE_TEST_RUNTIME_ROOT"]: root,
        ["MAIA_NODE_TEST_SECRET"]: SECRET,
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  children.add(child);
  child.stderr?.on("data", () => {
    /* Drain helper/Git logs so the pipe cannot stall the node. */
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
        reject(new Error(`maia-node exited ${String(code)}`));
      });
    }),
    "node readiness",
  );
  return { child, root };
};

const runCli = (node: RunningNode, arguments_: readonly string[]) => {
  const output = spawnSync(process.execPath, [CLI_BIN_PATH, ...arguments_], {
    encoding: "utf8",
    env: {
      ...process.env,
      ["MAIA_CLI_TEST_MODE"]: "1",
      ["MAIA_CLI_TEST_RUNTIME_ROOT"]: node.root,
      ["MAIA_NODE_COMPILE_CACHE"]: "0",
      ["MAIA_NODE_TEST_SECRET"]: SECRET,
    },
    maxBuffer: PROCESS_MAX_OUTPUT_BYTES,
    timeout: PROCESS_DEADLINE_MS,
  });
  expect(output.error).toBeUndefined();
  expect(output.signal).toBeNull();
  expect(output.stdout).not.toContain(SECRET);
  expect(output.stderr).not.toContain(SECRET);
  return { code: output.status, stderr: output.stderr, stdout: output.stdout };
};

const parseJson = (text: string): unknown => JSON.parse(text.trim());

const fixtureGitEnvironment = (): NodeJS.ProcessEnv => {
  const environment: NodeJS.ProcessEnv = {};
  environment.GIT_CONFIG_GLOBAL = "/dev/null";
  environment.GIT_CONFIG_NOSYSTEM = "1";
  environment.GIT_TERMINAL_PROMPT = "0";
  environment.HOME = "/var/empty";
  environment.LANG = "C";
  environment.LC_ALL = "C";
  environment.PATH = "/usr/bin:/bin";
  return environment;
};

const runGit = (cwd: string, arguments_: readonly string[]) => {
  const output = spawnSync("/usr/bin/git", ["-C", cwd, ...arguments_], {
    encoding: "utf8",
    env: fixtureGitEnvironment(),
    maxBuffer: PROCESS_MAX_OUTPUT_BYTES,
    timeout: PROCESS_DEADLINE_MS,
  });
  expect(output.error).toBeUndefined();
  expect(output.signal).toBeNull();
  expect(output.status, output.stderr).toBe(0);
  return output.stdout;
};

const nodeDescendants = (node: RunningNode): readonly number[] => {
  const rootPid = node.child.pid;
  if (rootPid === undefined) throw new Error("The node process ID is missing.");
  const output = spawnSync("/bin/ps", ["-axo", "pid=,ppid="], {
    encoding: "utf8",
    maxBuffer: PROCESS_MAX_OUTPUT_BYTES,
    timeout: PROCESS_DEADLINE_MS,
  });
  expect(output.status, output.stderr).toBe(0);
  const childrenByParent = new Map<number, number[]>();
  output.stdout.split("\n").forEach((line) => {
    const [pidText, parentText] = line.trim().split(/\s+/u);
    const pid = Number(pidText);
    const parent = Number(parentText);
    if (!Number.isSafeInteger(pid) || !Number.isSafeInteger(parent)) return;
    childrenByParent.set(parent, [
      ...(childrenByParent.get(parent) ?? []),
      pid,
    ]);
  });
  const collect = (
    pending: readonly number[],
    found: readonly number[],
  ): readonly number[] => {
    const [pid, ...rest] = pending;
    return pid === undefined
      ? found
      : collect(
          [...rest, ...(childrenByParent.get(pid) ?? [])],
          [...found, pid],
        );
  };
  return collect(childrenByParent.get(rootPid) ?? [], []).toSorted(
    (left, right) => left - right,
  );
};

const initializeGitRepository = async (hookSentinel?: string) => {
  const parent = await mkdtemp(join(tmpdir(), "maia-w2-repo-"));
  roots.add(parent);
  const repository = join(parent, "repository");
  await mkdir(repository, { mode: 0o700 });
  runGit(repository, ["init", "--quiet", "--initial-branch=main"]);
  runGit(repository, ["config", "user.email", "maia@example.invalid"]);
  runGit(repository, ["config", "user.name", "Maia Lifecycle"]);
  await writeFile(join(repository, "README.md"), "# w2-lifecycle\n", "utf8");
  runGit(repository, ["add", "README.md"]);
  runGit(repository, ["commit", "--quiet", "--message", "initial"]);
  if (hookSentinel !== undefined) {
    await writeFile(
      join(repository, ".git", "hooks", "post-checkout"),
      `#!/bin/sh\nprintf 'unsafe\\n' > '${hookSentinel}'\n`,
      { encoding: "utf8", mode: 0o700 },
    );
  }
  return {
    head: runGit(repository, ["rev-parse", "HEAD"]).trim(),
    parent,
    repository,
  };
};

const registrationIds = (output: unknown) => {
  if (
    !Predicate.isObject(output) ||
    !Predicate.isObject(output.result) ||
    !Predicate.isObject(output.result.result) ||
    typeof output.result.result.projectId !== "string" ||
    typeof output.result.result.repositoryId !== "string"
  ) {
    throw new TypeError("The W2 registration result is invalid.");
  }
  return {
    projectId: output.result.result.projectId,
    repositoryId: output.result.result.repositoryId,
  };
};

const nestedResult = (output: unknown): unknown => {
  if (!Predicate.isObject(output) || !Predicate.isObject(output.result)) {
    throw new TypeError("The W2 CLI envelope is invalid.");
  }
  return output.result.result;
};

const createdWorkspaceId = (output: unknown): string => {
  const result = nestedResult(output);
  if (
    !Predicate.isObject(result) ||
    !Predicate.isObject(result.workspace) ||
    typeof result.workspace.id !== "string"
  ) {
    throw new TypeError("The W2 create result is invalid.");
  }
  return result.workspace.id;
};

const listedManagedWorktreePath = async (
  repository: string,
): Promise<string> => {
  const canonicalRepository = await realpath(repository);
  const listed = await Promise.all(
    runGit(repository, ["worktree", "list", "--porcelain"])
      .split("\n")
      .filter((line) => line.startsWith("worktree "))
      .map(async (line) => realpath(line.slice("worktree ".length))),
  );
  const extra = listed.find((path) => path !== canonicalRepository);
  if (extra === undefined)
    throw new Error("The managed Git worktree path is missing.");
  return extra;
};

const openStoppedDatabase = (node: RunningNode): DatabaseSync => {
  const location = resolveCurrentLocalNodeProfileLocation({
    profile: "default",
    runtimeRootOverride: node.root,
  });
  const database = new DatabaseSync(
    join(location.runtimeDirectory, "maia.sqlite"),
  );
  configureDatabase(database);
  return database;
};

const registerProject = (
  node: RunningNode,
  repository: string,
  commandId: string,
) => {
  const registered = runCli(node, [
    "project",
    "register",
    repository,
    "--command-id",
    commandId,
    "--json",
  ]);
  expect(registered.code, registered.stderr).toBe(0);
  return registrationIds(parseJson(registered.stdout));
};

const createWorktree = (
  node: RunningNode,
  input: {
    readonly commandId: string;
    readonly head: string;
    readonly projectId: string;
    readonly repositoryId: string;
  },
) => {
  const created = runCli(node, [
    "execution",
    "worktree",
    "create",
    "--project",
    input.projectId,
    "--repository",
    input.repositoryId,
    "--base",
    input.head,
    "--expected-project-revision",
    "1",
    "--command-id",
    input.commandId,
    "--json",
  ]);
  expect(created.code, created.stderr).toBe(0);
  return created;
};

const checkpointDigest = (sourceRevision: string) => {
  const material = Buffer.from(
    JSON.stringify({ kind: "clean-git", sourceRevision }),
    "utf8",
  );
  return {
    byteLength: material.byteLength,
    contentDigest: `sha256:${createHash("sha256").update(material).digest("hex")}`,
  };
};

it("proves owned create identity, hook denial, dirty/active refusal, checkpoint digest, and cleanup", async () => {
  const hookSentinel = join(tmpdir(), `maia-w2-hook-${String(process.pid)}`);
  await rm(hookSentinel, { force: true });
  const fixture = await initializeGitRepository(hookSentinel);
  const node = await startNode();
  const sentinel = spawn("/bin/sleep", ["30"], { stdio: "ignore" });
  children.add(sentinel);
  const descendantsBefore = nodeDescendants(node);
  const ids = registerProject(node, fixture.repository, "command_w2_project");
  const created = createWorktree(node, {
    ...ids,
    commandId: "command_w2_create",
    head: fixture.head,
  });
  const workspaceId = createdWorkspaceId(parseJson(created.stdout));
  const replay = createWorktree(node, {
    ...ids,
    commandId: "command_w2_create",
    head: fixture.head,
  });
  expect(nestedResult(parseJson(replay.stdout))).toMatchObject({
    delivery: "duplicate",
  });
  const worktreePath = await listedManagedWorktreePath(fixture.repository);
  expect(worktreePath).toContain("/.maia-worktrees/");
  expect(dirname(dirname(worktreePath))).toBe(await realpath(fixture.parent));
  const reportedCommon = runGit(worktreePath, [
    "rev-parse",
    "--git-common-dir",
  ]).trim();
  const commonDirectory = await realpath(
    isAbsolute(reportedCommon)
      ? reportedCommon
      : join(worktreePath, reportedCommon),
  );
  expect(commonDirectory).toBe(
    await realpath(join(fixture.repository, ".git")),
  );
  await expect(lstat(hookSentinel)).rejects.toMatchObject({ code: "ENOENT" });

  const connection = await connectNodeApi({
    profile: "default",
    runtimeRootOverride: node.root,
  });
  const status = await connection.client.showExecutionWorktreeStatus(
    { workspaceId },
    { messageId: "request_w2_status" },
  );
  expect(status).toMatchObject({
    checkout: { branch: `maia/${workspaceId}`, dirty: false },
    latestOperation: { state: "succeeded" },
    trust: "trusted_worktree",
    workspace: { id: workspaceId, state: "ready" },
  });
  if (status.instance === undefined)
    throw new Error("Worktree instance missing.");
  const expectedCheckpoint = checkpointDigest(fixture.head);
  const checkpointCreated = runCli(node, [
    "execution",
    "checkpoint",
    "create",
    "--instance",
    status.instance.id,
    "--expected-instance-revision",
    status.instance.revision,
    "--command-id",
    "command_w2_checkpoint",
    "--json",
  ]);
  expect(checkpointCreated.code, checkpointCreated.stderr).toBe(0);
  expect(nestedResult(parseJson(checkpointCreated.stdout))).toMatchObject({
    checkpoint: expectedCheckpoint,
    delivery: "new",
    operation: { state: "succeeded" },
  });
  const afterCheckpoint = await connection.client.showExecutionWorktreeStatus(
    { workspaceId },
    { messageId: "request_w2_status_after_checkpoint" },
  );
  if (afterCheckpoint.instance === undefined)
    throw new Error("Worktree instance missing after checkpoint.");

  await writeFile(join(worktreePath, "dirty.txt"), "dirty\n", "utf8");
  const dirtyPlan = runCli(node, [
    "execution",
    "worktree",
    "remove",
    "plan",
    workspaceId,
    "--json",
  ]);
  expect(dirtyPlan.code, dirtyPlan.stderr).toBe(0);
  expect(nestedResult(parseJson(dirtyPlan.stdout))).toMatchObject({
    plan: { blockers: ["worktree_dirty"], eligible: false },
  });
  const dirtyCheckpoint = runCli(node, [
    "execution",
    "checkpoint",
    "create",
    "--instance",
    afterCheckpoint.instance.id,
    "--expected-instance-revision",
    afterCheckpoint.instance.revision,
    "--command-id",
    "command_w2_checkpoint_dirty",
    "--json",
  ]);
  expect(dirtyCheckpoint.code, dirtyCheckpoint.stderr).toBe(0);
  expect(nestedResult(parseJson(dirtyCheckpoint.stdout))).toMatchObject({
    operation: { failure: "worktree_dirty", state: "failed" },
  });
  await rm(join(worktreePath, "dirty.txt"));
  const sessionCreated = runCli(node, [
    "session",
    "create",
    "--workspace",
    workspaceId,
    "--command-id",
    "command_w2_session",
    "--json",
  ]);
  expect(sessionCreated.code, sessionCreated.stderr).toBe(0);
  const activePlan = runCli(node, [
    "execution",
    "worktree",
    "remove",
    "plan",
    workspaceId,
    "--json",
  ]);
  expect(activePlan.code, activePlan.stderr).toBe(0);
  expect(nestedResult(parseJson(activePlan.stdout))).toMatchObject({
    plan: { blockers: ["session_active"], eligible: false },
  });

  expect(nodeDescendants(node)).toEqual(descendantsBefore);
  expect(sentinel.exitCode).toBeNull();
  await connection.client.shutdown({ messageId: "request_w2_owned_shutdown" });
  expect(await waitForExit(node.child)).toBe(0);
}, 30_000);

it("keeps imported worktrees unregister-only and isolates moved/missing observations", async () => {
  const first = await initializeGitRepository();
  const second = await initializeGitRepository();
  const node = await startNode();
  const firstIds = registerProject(
    node,
    first.repository,
    "command_w2_first_project",
  );
  const secondIds = registerProject(
    node,
    second.repository,
    "command_w2_second_project",
  );
  const created = createWorktree(node, {
    ...firstIds,
    commandId: "command_w2_first_create",
    head: first.head,
  });
  const createdWorkspaceId_ = createdWorkspaceId(parseJson(created.stdout));
  const createdPath = await listedManagedWorktreePath(first.repository);
  const importedRequested = join(second.parent, "imported");
  runGit(second.repository, [
    "worktree",
    "add",
    "-b",
    "imported-lifecycle",
    importedRequested,
    second.head,
  ]);
  const importedPath = await realpath(importedRequested);
  const imported = runCli(node, [
    "execution",
    "worktree",
    "import",
    importedPath,
    "--project",
    secondIds.projectId,
    "--repository",
    secondIds.repositoryId,
    "--expected-project-revision",
    "1",
    "--command-id",
    "command_w2_import",
    "--json",
  ]);
  expect(imported.code, imported.stderr).toBe(0);
  const importedWorkspaceId = createdWorkspaceId(parseJson(imported.stdout));
  expect(importedWorkspaceId).not.toBe(createdWorkspaceId_);

  const movedPath = `${createdPath}-moved`;
  await rename(createdPath, movedPath);
  await mkdir(createdPath, { mode: 0o700 });
  const movedPlan = runCli(node, [
    "execution",
    "worktree",
    "remove",
    "plan",
    createdWorkspaceId_,
    "--json",
  ]);
  expect(movedPlan.code, movedPlan.stderr).toBe(0);
  expect(nestedResult(parseJson(movedPlan.stdout))).toMatchObject({
    plan: { blockers: ["worktree_moved"], eligible: false },
  });
  await rm(createdPath, { force: true, recursive: true });
  await rename(movedPath, createdPath);

  const importedPlan = runCli(node, [
    "execution",
    "worktree",
    "remove",
    "plan",
    importedWorkspaceId,
    "--json",
  ]);
  expect(importedPlan.code, importedPlan.stderr).toBe(0);
  const importedPlanResult = nestedResult(parseJson(importedPlan.stdout));
  if (
    !Predicate.isObject(importedPlanResult) ||
    !Predicate.isObject(importedPlanResult.plan) ||
    typeof importedPlanResult.plan.digest !== "string" ||
    typeof importedPlanResult.plan.id !== "string" ||
    typeof importedPlanResult.plan.workspaceRevision !== "string"
  ) {
    throw new TypeError("The imported removal plan is invalid.");
  }
  expect(importedPlanResult.plan.eligible).toBe(true);
  const unregistered = runCli(node, [
    "execution",
    "worktree",
    "remove",
    "apply",
    importedWorkspaceId,
    "--plan",
    importedPlanResult.plan.id,
    "--plan-digest",
    importedPlanResult.plan.digest,
    "--expected-workspace-revision",
    importedPlanResult.plan.workspaceRevision,
    "--command-id",
    "command_w2_import_remove",
    "--json",
  ]);
  expect(unregistered.code, unregistered.stderr).toBe(0);
  expect(nestedResult(parseJson(unregistered.stdout))).toMatchObject({
    operation: { cleanup: "clean", state: "succeeded" },
  });
  const importedMetadata = await lstat(importedPath);
  expect(importedMetadata.isDirectory()).toBe(true);
  expect(await listedManagedWorktreePath(first.repository)).toBe(createdPath);

  const connection = await connectNodeApi({
    profile: "default",
    runtimeRootOverride: node.root,
  });
  await connection.client.shutdown({
    messageId: "request_w2_import_shutdown",
  });
  expect(await waitForExit(node.child)).toBe(0);
}, 20_000);

it("fences a crash after Git mutation as outcome_unknown and reconciles from exact identity", async () => {
  const fixture = await initializeGitRepository();
  const node = await startNode();
  const ids = registerProject(
    node,
    fixture.repository,
    "command_w2_crash_project",
  );
  const connection = await connectNodeApi({
    profile: "default",
    runtimeRootOverride: node.root,
  });
  await connection.client.shutdown({
    messageId: "request_w2_crash_seed_shutdown",
  });
  expect(await waitForExit(node.child)).toBe(0);

  const recordedAt = "2026-08-22T00:30:00.000Z";
  const database = openStoppedDatabase(node);
  const prepared = prepareExecutionWorktreeCreate(database, {
    parameters: {
      baseRevision: fixture.head,
      commandId: "command_w2_crash_create",
      expectedProjectRevision: "1",
      kind: "git-worktree",
      projectId: ids.projectId,
      repositoryId: ids.repositoryId,
    },
    recordedAt,
    requestDigest: "a".repeat(64),
  });
  const claimed = claimPreparedExecutionWorktreeOperation(
    database,
    prepared.operation.id,
    "2026-08-22T00:30:01.000Z",
  );
  if (claimed.kind !== "claimed") throw new Error("Claim missing.");
  await mkdir(dirname(claimed.launch.plannedPath), { mode: 0o700 });
  runGit(fixture.repository, [
    "worktree",
    "add",
    "--no-track",
    "-b",
    claimed.launch.branch,
    claimed.launch.plannedPath,
    claimed.launch.baseRevision,
  ]);
  settleExecutionWorktreeOperation(database, {
    operationId: prepared.operation.id,
    recordedAt: "2026-08-22T00:30:02.000Z",
    settlement: { state: "outcome_unknown" },
  });
  expect(
    readExecutionWorktreeLaunch(database, prepared.operation.id).operation,
  ).toMatchObject({ cleanup: "unknown", state: "outcome_unknown" });
  database.close();

  const restarted = await startNode(node.root);
  const status = runCli(restarted, [
    "execution",
    "worktree",
    "status",
    prepared.workspace.id,
    "--json",
  ]);
  expect(status.code, status.stderr).toBe(0);
  expect(nestedResult(parseJson(status.stdout))).toMatchObject({
    latestOperation: {
      id: prepared.operation.id,
      state: "outcome_unknown",
    },
    workspace: { state: "provisioning" },
  });
  const reconciled = runCli(restarted, [
    "execution",
    "worktree",
    "reconcile",
    prepared.operation.id,
    "--expected-operation-revision",
    "3",
    "--command-id",
    "command_w2_crash_reconcile",
    "--json",
  ]);
  expect(reconciled.code, reconciled.stderr).toBe(0);
  expect(nestedResult(parseJson(reconciled.stdout))).toMatchObject({
    delivery: "new",
    operation: { cleanup: "clean", state: "succeeded" },
  });
  const replay = runCli(restarted, [
    "execution",
    "worktree",
    "reconcile",
    prepared.operation.id,
    "--expected-operation-revision",
    "3",
    "--command-id",
    "command_w2_crash_reconcile",
    "--json",
  ]);
  expect(replay.code, replay.stderr).toBe(0);
  expect(nestedResult(parseJson(replay.stdout))).toMatchObject({
    delivery: "duplicate",
  });
  const ready = runCli(restarted, [
    "execution",
    "worktree",
    "status",
    prepared.workspace.id,
    "--json",
  ]);
  expect(ready.code, ready.stderr).toBe(0);
  expect(nestedResult(parseJson(ready.stdout))).toMatchObject({
    latestOperation: { state: "succeeded" },
    workspace: { state: "ready" },
  });
  expect(nodeDescendants(restarted)).toEqual([]);
  const restartedConnection = await connectNodeApi({
    profile: "default",
    runtimeRootOverride: restarted.root,
  });
  await restartedConnection.client.shutdown({
    messageId: "request_w2_crash_shutdown",
  });
  expect(await waitForExit(restarted.child)).toBe(0);
}, 20_000);
