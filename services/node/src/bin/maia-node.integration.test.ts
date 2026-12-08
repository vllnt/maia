import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { watch } from "node:fs";
import {
  access,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  stat,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

import {
  NODE_API_CONNECTION_DESCRIPTOR_VERSION,
  nodeApiConnectionDescriptorSchema,
  type NodeApiReadyRecord,
  nodeApiReadyRecordSchema,
  projectRegisterResultSchema,
  receiptGetResultSchema,
  sessionAttachFrameSchema,
} from "@maiaos/protocol";
import { resolveCurrentLocalNodeProfileLocation } from "@maiaos/protocol/node-profile";
import { connectNodeApi } from "@maiaos/sdk/node";
import { Effect } from "effect";
import * as Predicate from "effect/Predicate";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";

import { LATEST_SCHEMA_VERSION } from "../storage/schema/index.js";
import {
  builtNodeConfig,
  builtNodeHomeEnvironment,
  uncachedNodeHome,
} from "../testing/built-node-environment.js";

import {
  AUTHENTICATED_READINESS_P95_BUDGET_MS,
  BOOTSTRAP_P95_BUDGET_MS,
  CLI_STATUS_OUTPUT_MAX_BYTES,
  CLI_STATUS_P95_BUDGET_MS,
  formatSampleSummary,
  parseStartupPhaseDurations,
  readStartupPhaseDurations,
  SDK_STATUS_P95_BUDGET_MS,
  STARTUP_PHASES,
  type StartupPhase,
  summarizeSamples,
  writeStartupBenchmarkEvidence,
} from "./testing/benchmark-evidence.js";
import { installDetectFakes } from "./testing/detect-fakes.js";

const NODE_BIN_PATH = fileURLToPath(
  new URL("../../dist/bin/maia-node.mjs", import.meta.url),
);
const CLI_BIN_PATH = fileURLToPath(
  new URL("../../../../apps/cli/dist/bin/maia.mjs", import.meta.url),
);
/**
 * Every sample and spawn here runs with the compile cache off, so startup
 * history stays comparable and nothing writes to the real state folder.
 */
const uncachedHome = uncachedNodeHome();
const UNCACHED_ENVIRONMENT = uncachedHome.environment;
/** The Maia homes of the Nodes `spawnNode` starts, outside each runtime root. */
const nodeHome = await mkdtemp(join(tmpdir(), "m-home-"));
/** The home of the Node at `root`, which its CLI shares. */
const homeOf = (root: string): string => join(nodeHome, basename(root));
/** A hang guard for every wait on a child process: a boot takes 0.2 s idle, and a starved one has passed 2 s. */
const PROCESS_DEADLINE_MS = 8000;
const PROCESS_MAX_OUTPUT_BYTES = 64 * 1024;
const REAL_PROCESS_TEST_TIMEOUT_MS = 15_000;

vi.setConfig({ testTimeout: REAL_PROCESS_TEST_TIMEOUT_MS });

type RunningNode = {
  readonly child: ChildProcess;
  readonly connection: Awaited<ReturnType<typeof connectNodeApi>>;
  readonly credential: string;
  readonly observabilityPath: string;
  readonly ready: NodeApiReadyRecord;
  readonly root: string;
  readonly runtimeDirectory: string;
  readonly stderr: () => string;
};

type ProcessOutput = {
  readonly code: null | number;
  readonly stderr: string;
  readonly stdout: string;
};

type SpawnNodeOptions = {
  readonly databaseAcquisitionBarrier?: boolean;
  readonly environment?: Readonly<Record<string, string>>;
  readonly parentPipe?: boolean;
  readonly preparedClaimBarrier?: boolean;
  readonly reconcileFailure?: boolean;
  readonly startupBarrier?: boolean;
  readonly telemetryWriteBarrier?: boolean;
};

const children = new Set<ChildProcess>();
const runtimeRoots = new Set<string>();
const noOperation = (): void => undefined;

const withDeadline = async <TValue>(
  promise: Promise<TValue>,
  milliseconds: number,
  label: string,
): Promise<TValue> => {
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`${label} exceeded its deadline.`));
    }, milliseconds);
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
    child.once("exit", (code) => {
      resolve(code);
    });
  });
};

const stopChild = async (child: ChildProcess): Promise<void> => {
  if (child.exitCode !== null || child.signalCode !== null) return;
  child.kill("SIGTERM");
  try {
    await withDeadline(waitForExit(child), 2500, "process cleanup");
  } catch {
    child.kill("SIGKILL");
    await waitForExit(child);
  }
};

afterAll(async () => {
  uncachedHome.remove();
  await rm(nodeHome, { force: true, recursive: true });
});

afterEach(async () => {
  await Promise.all([...children].map((child) => stopChild(child)));
  await Promise.all(
    [...runtimeRoots].map((path) => rm(path, { force: true, recursive: true })),
  );
  children.clear();
  runtimeRoots.clear();
});

const spawnNode = (
  root: string,
  options: SpawnNodeOptions = {},
): ChildProcess => {
  const environment = {
    ...process.env,
    ...builtNodeHomeEnvironment(homeOf(root), root),
    ...options.environment,
    ["MAIA_DESKTOP_PARENT_PIPE"]: options.parentPipe === true ? "1" : "0",
    ["MAIA_NODE_TEST_COOPERATIVE_PROCESS_FIXTURE"]: "1",
    ["MAIA_TEST_MODE"]: "1",
    ...(options.databaseAcquisitionBarrier === true
      ? { ["MAIA_NODE_TEST_DATABASE_ACQUISITION_BARRIER"]: "1" }
      : {}),
    ...(options.preparedClaimBarrier === true
      ? { ["MAIA_NODE_TEST_PREPARED_CLAIM_BARRIER"]: "1" }
      : {}),
    ...(options.reconcileFailure === true
      ? { ["MAIA_NODE_TEST_RECONCILE_FAILURE"]: "1" }
      : {}),
    ...(options.startupBarrier === true
      ? { ["MAIA_NODE_TEST_STARTUP_BARRIER"]: "1" }
      : {}),
    ...(options.telemetryWriteBarrier === true
      ? { ["MAIA_NODE_TEST_TELEMETRY_WRITE_BARRIER"]: "1" }
      : {}),
  };
  const child = spawn(
    process.execPath,
    [NODE_BIN_PATH, "--desktop", "--json"],
    {
      env: environment,
      stdio: [
        options.parentPipe === undefined ? "ignore" : "pipe",
        "pipe",
        "pipe",
      ],
    },
  );
  children.add(child);
  return child;
};

const requireChildPid = (child: ChildProcess): number => {
  if (child.pid === undefined) throw new Error("The test process has no PID.");
  return child.pid;
};

const findPreparedClaimForPid = async (
  runtimeDirectory: string,
  pid: number,
): Promise<string> => {
  const prefix = `instance.lock.claim-${String(pid)}-`;
  const entries = await readdir(runtimeDirectory);
  const matches = entries.filter((entry) => entry.startsWith(prefix));
  if (matches.length !== 1 || matches[0] === undefined) {
    throw new Error(`Expected one prepared claim for PID ${String(pid)}.`);
  }
  return join(runtimeDirectory, matches[0]);
};

const collectStream = (
  child: ChildProcess,
  channel: "stderr" | "stdout",
): { readonly read: () => string } => {
  let output = "";
  child[channel]?.on("data", (chunk: Buffer) => {
    output += chunk.toString("utf8");
  });
  return { read: () => output };
};

type WaitForStreamTextInput = {
  readonly channel: "stderr" | "stdout";
  readonly child: ChildProcess;
  readonly expected: string;
  readonly read: () => string;
};

const waitForStreamText = (input: WaitForStreamTextInput): Promise<void> =>
  withDeadline(
    new Promise((resolve, reject) => {
      const stream = input.child[input.channel];
      const cleanup = (): void => {
        stream?.off("data", inspect);
        input.child.off("exit", onExit);
      };
      const inspect = (): void => {
        if (!input.read().includes(input.expected)) return;
        cleanup();
        resolve();
      };
      const onExit = (): void => {
        cleanup();
        reject(new Error(`Process exited before emitting ${input.expected}.`));
      };
      stream?.on("data", inspect);
      input.child.on("exit", onExit);
      inspect();
    }),
    PROCESS_DEADLINE_MS,
    `process output ${input.expected}`,
  );

const waitForReadiness = (
  child: ChildProcess,
  stderr: () => string,
): Promise<NodeApiReadyRecord> =>
  withDeadline(
    new Promise((resolve, reject) => {
      let output = "";
      const onData = (chunk: Buffer): void => {
        output += chunk.toString("utf8");
        const newline = output.indexOf("\n");
        if (newline < 0) return;
        child.stdout?.off("data", onData);
        try {
          const value = JSON.parse(output.slice(0, newline)) as unknown;
          resolve(nodeApiReadyRecordSchema.parse(value));
        } catch (error) {
          reject(
            error instanceof Error ? error : new Error("Invalid readiness."),
          );
        }
      };
      child.stdout?.on("data", onData);
      child.once("exit", (code) => {
        reject(new Error(`maia-node exited ${String(code)}: ${stderr()}`));
      });
    }),
    PROCESS_DEADLINE_MS,
    "node readiness",
  );

const resolveRuntimeDirectory = async (root: string): Promise<string> => {
  const entries = await readdir(root, { withFileTypes: true });
  const directories = entries.filter((entry) => entry.isDirectory());
  if (directories.length !== 1 || directories[0] === undefined) {
    throw new Error("Expected one isolated Maia runtime directory.");
  }
  return join(root, directories[0].name);
};

type CompleteRunningNodeInput = {
  readonly child: ChildProcess;
  readonly ready: NodeApiReadyRecord;
  readonly root: string;
  readonly stderr: () => string;
};

const completeRunningNode = async (
  input: CompleteRunningNodeInput,
): Promise<RunningNode> => {
  const { child, ready, root, stderr } = input;
  const runtimeDirectory = await resolveRuntimeDirectory(root);
  const location = resolveCurrentLocalNodeProfileLocation({
    profile: "default",
    runtimeRootOverride: root,
  });
  expect(location.runtimeDirectory).toBe(runtimeDirectory);
  const credentialFile = await readFile(location.credentialPath, "utf8");
  const connection = await connectNodeApi({
    profile: "default",
    runtimeRootOverride: root,
  });
  return {
    child,
    connection,
    credential: credentialFile.trim(),
    observabilityPath: join(runtimeDirectory, "events.ndjson"),
    ready,
    root,
    runtimeDirectory,
    stderr,
  };
};

const startNodeInRoot = async (root: string): Promise<RunningNode> => {
  const child = spawnNode(root);
  const stderr = collectStream(child, "stderr");
  const ready = await waitForReadiness(child, stderr.read);
  return completeRunningNode({ child, ready, root, stderr: stderr.read });
};

const startNode = async (
  existingRoot?: string,
  options: SpawnNodeOptions = {},
): Promise<RunningNode> => {
  const root = existingRoot ?? (await mkdtemp(join(tmpdir(), "m-")));
  runtimeRoots.add(root);
  const child = spawnNode(root, options);
  const stderr = collectStream(child, "stderr");
  const ready = await waitForReadiness(child, stderr.read);
  return completeRunningNode({ child, ready, root, stderr: stderr.read });
};

const waitForRuntimeDirectoryCreation = async (
  root: string,
): Promise<string> => {
  const watchedRoot = await realpath(root);
  let closeWatcher = noOperation;
  try {
    return await withDeadline(
      new Promise((resolve, reject) => {
        const inspect = (): void => {
          void readdir(root, { withFileTypes: true })
            .then((entries) => {
              const directory = entries.find((entry) => entry.isDirectory());
              if (directory !== undefined) resolve(join(root, directory.name));
            })
            .catch(reject);
        };
        const watcher = watch(watchedRoot, { persistent: false }, inspect);
        closeWatcher = () => {
          watcher.close();
        };
        inspect();
      }),
      PROCESS_DEADLINE_MS,
      "runtime directory creation",
    );
  } finally {
    closeWatcher();
  }
};

const waitForFileCreation = async (
  directory: string,
  name: string,
): Promise<string> => {
  const path = join(directory, name);
  const watchedDirectory = await realpath(directory);
  let closeWatcher = noOperation;
  try {
    return await withDeadline(
      new Promise((resolve, reject) => {
        const inspect = (): void => {
          void access(path)
            .then(() => {
              resolve(path);
            })
            .catch((error: unknown) => {
              if (!(
                error instanceof Error &&
                "code" in error &&
                error.code === "ENOENT"
              )) {
                reject(
                  error instanceof Error ? error : new Error(String(error)),
                );
              }
            });
        };
        const watcher = watch(watchedDirectory, { persistent: false }, inspect);
        closeWatcher = () => {
          watcher.close();
        };
        inspect();
      }),
      PROCESS_DEADLINE_MS,
      "startup barrier creation",
    );
  } finally {
    closeWatcher();
  }
};

const createSdkNodeClient = (node: RunningNode) => node.connection.client;

const callStatusThroughSdk = (node: RunningNode) =>
  createSdkNodeClient(node).status({ messageId: "node_sdk_status_01" });

const callShutdownThroughSdk = (node: RunningNode) =>
  createSdkNodeClient(node).shutdown({ messageId: "node_sdk_shutdown_01" });

const call = async (
  node: RunningNode,
  method: "node.shutdown" | "node.status",
) => ({
  payload: {
    ok: true as const,
    result:
      method === "node.status"
        ? await callStatusThroughSdk(node)
        : await callShutdownThroughSdk(node),
  },
});

const expectMissing = async (path: string): Promise<void> => {
  await expect(access(path)).rejects.toMatchObject({ code: "ENOENT" });
};

const waitForProcessOutput = async (
  child: ChildProcess,
): Promise<ProcessOutput> => {
  const stderr = collectStream(child, "stderr");
  const stdout = collectStream(child, "stdout");
  const code = await withDeadline(
    waitForExit(child),
    PROCESS_DEADLINE_MS,
    "contending node exit",
  );
  return { code, stderr: stderr.read(), stdout: stdout.read() };
};

const parseLastJsonLine = (output: string): unknown => {
  const lines = output.trim().split("\n");
  return JSON.parse(lines.at(-1) ?? "null") as unknown;
};

const readStatusThroughBuiltCli = (node: RunningNode): ProcessOutput => {
  const output = spawnSync(
    process.execPath,
    [CLI_BIN_PATH, "status", "--json"],
    {
      encoding: "utf8",
      env: {
        ...process.env,
        ["MAIA_HOME"]: homeOf(node.root),
        ["MAIA_TEST_MODE"]: "1",
      },
      maxBuffer: PROCESS_MAX_OUTPUT_BYTES,
      timeout: PROCESS_DEADLINE_MS,
    },
  );
  expect(output.error).toBeUndefined();
  expect(output.signal).toBeNull();
  return {
    code: output.status,
    stderr: output.stderr,
    stdout: output.stdout,
  };
};

const runBuiltCli = (
  node: RunningNode,
  arguments_: readonly string[],
): ProcessOutput => {
  const output = spawnSync(process.execPath, [CLI_BIN_PATH, ...arguments_], {
    encoding: "utf8",
    env: {
      ...process.env,
      ["MAIA_HOME"]: homeOf(node.root),
      ["MAIA_TEST_MODE"]: "1",
    },
    maxBuffer: PROCESS_MAX_OUTPUT_BYTES,
    timeout: PROCESS_DEADLINE_MS,
  });
  expect(output.error).toBeUndefined();
  expect(output.signal).toBeNull();
  return {
    code: output.status,
    stderr: output.stderr,
    stdout: output.stdout,
  };
};

const initializeGitRepository = async (
  parent: string,
  name: string,
): Promise<string> => {
  const path = join(parent, name);
  await mkdir(path, { mode: 0o700 });
  const run = (arguments_: readonly string[]): void => {
    const result = spawnSync("git", ["-C", path, ...arguments_], {
      encoding: "utf8",
      maxBuffer: PROCESS_MAX_OUTPUT_BYTES,
      timeout: PROCESS_DEADLINE_MS,
    });
    expect(result.error).toBeUndefined();
    expect(result.signal).toBeNull();
    expect(result.status, result.stderr).toBe(0);
  };
  run(["init", "--quiet"]);
  run(["config", "user.email", "maia@example.invalid"]);
  run(["config", "user.name", "Maia Integration"]);
  await writeFile(join(path, "README.md"), `# ${name}\n`, "utf8");
  run(["add", "README.md"]);
  run(["commit", "--quiet", "--message", "initial"]);
  return path;
};

const startStaleLockContenders = async (
  root: string,
  count: number,
): Promise<RunningNode> => {
  const contenders = Array.from({ length: count }, (_, index) => {
    const child = spawnNode(root);
    const stderr = collectStream(child, "stderr");
    const readiness = waitForReadiness(child, stderr.read).then((ready) => ({
      child,
      index,
      ready,
      stderr: stderr.read,
    }));
    return { child, index, readiness, stderr: stderr.read };
  });
  const winner = await withDeadline(
    Promise.any(contenders.map(({ readiness }) => readiness)),
    PROCESS_DEADLINE_MS,
    "stale-lock recovery winner",
  );
  const loserOutputs = await Promise.all(
    contenders
      .filter(({ index }) => index !== winner.index)
      .map(async ({ child, stderr }) => ({
        code: await withDeadline(
          waitForExit(child),
          PROCESS_DEADLINE_MS,
          "stale-lock contender exit",
        ),
        stderr: stderr(),
      })),
  );
  expect(
    loserOutputs.map(({ code }) => code),
    JSON.stringify(loserOutputs),
  ).toEqual(Array.from({ length: count - 1 }, () => 75));
  return completeRunningNode({
    child: winner.child,
    ready: winner.ready,
    root,
    stderr: winner.stderr,
  });
};

describe("maia-node desktop HTTP/WebSocket process boundary", () => {
  it("publishes secure discovery and authenticates the exact live node", async () => {
    const node = await startNode();
    const connection = await connectNodeApi({
      profile: "default",
      runtimeRootOverride: node.root,
    });
    expect(connection.descriptor).toMatchObject({
      instanceId: node.ready.instanceId,
      kind: "maia.node-api.connection",
      lifecycle: "ready",
      lifecycleOwner: "desktop",
      pid: node.ready.pid,
      profile: "default",
      startedAt: node.ready.startedAt,
    });
    expect(connection.status).toMatchObject({
      instanceId: node.ready.instanceId,
      lifecycle: "ready",
      method: "node.status",
      pid: node.ready.pid,
      processResources: {
        admission: { queuedSpawns: 0 },
        capability: {
          hardLimitEnforcement: "unavailable",
          observedPressureTermination: "disabled",
          releaseQualified: false,
        },
        cleanupUnknownTrees: 0,
        fencedTrees: 0,
        supervision: { trackedTrees: 0, watcherFibers: 0 },
      },
      storage: { integrity: "ok", journalMode: "wal" },
    });
    const cliStatus = readStatusThroughBuiltCli(node);
    expect(cliStatus.code, cliStatus.stderr).toBe(0);
    expect(cliStatus.stderr).toBe("");
    const cliStatusJson = parseLastJsonLine(cliStatus.stdout) as {
      readonly result?: { readonly node?: unknown };
    };
    expect(cliStatusJson).toMatchObject({
      ok: true,
      result: {
        command: "status",
        instanceId: node.ready.instanceId,
        lifecycle: "ready",
        pid: node.ready.pid,
        processResources: {
          capability: {
            hardLimitEnforcement: "unavailable",
            releaseQualified: false,
          },
        },
        profile: "default",
      },
    });
    expect(cliStatusJson.result?.node).toBeUndefined();
    const descriptorPath = join(node.runtimeDirectory, "connection.json");
    const descriptorContent = await readFile(descriptorPath, "utf8");
    expect(descriptorContent).not.toContain(node.credential);
    const descriptor = nodeApiConnectionDescriptorSchema.parse(
      JSON.parse(descriptorContent) as unknown,
    );
    expect(descriptor).toMatchObject({
      descriptorVersion: NODE_API_CONNECTION_DESCRIPTOR_VERSION,
      endpoint: node.ready.endpoint,
    });
    if (process.platform !== "win32") {
      const descriptorMetadata = await stat(descriptorPath);
      expect(descriptorMetadata.mode & 0o777).toBe(0o600);
      await expectMissing(join(node.runtimeDirectory, "node.sock"));
      await expectMissing(join(node.runtimeDirectory, "control.sock"));
    }
    const shutdown = await connection.client.shutdown({
      messageId: "node_discovered_shutdown_01",
    });
    expect(shutdown).toMatchObject({ accepted: true, method: "node.shutdown" });
    expect(await waitForExit(node.child)).toBe(0);
    await expectMissing(descriptorPath);
  });

  it("serves the exact built node through the public SDK transport", async () => {
    const node = await startNode();
    const status = await callStatusThroughSdk(node);
    expect(status).toMatchObject({
      instanceId: node.ready.instanceId,
      lifecycle: "ready",
      method: "node.status",
      storage: { integrity: "ok", journalMode: "wal" },
    });
    const shutdown = await callShutdownThroughSdk(node);
    expect(shutdown).toMatchObject({ accepted: true, method: "node.shutdown" });
    expect(await waitForExit(node.child)).toBe(0);
  });

  it("attaches the built CLI to a Session item stream on the exact built node", async () => {
    const node = await startNode();
    const root = await initializeGitRepository(node.root, "attach");
    const commandId = "command_integration_attach_project";
    const added = runBuiltCli(node, [
      "project",
      "register",
      root,
      "--name",
      "Attach",
      "--command-id",
      commandId,
      "--json",
    ]);
    expect(added.code, added.stderr).toBe(0);
    const receipt = parseLastJsonLine(
      runBuiltCli(node, ["receipt", "show", commandId, "--json"]).stdout,
    );
    const workspaceId = /"workspace":\{[^}]*?"id":"([^"]+)"/u.exec(
      JSON.stringify(receipt),
    )?.[1];
    expect(workspaceId).toBeDefined();
    const created = runBuiltCli(node, [
      "session",
      "create",
      "--workspace",
      workspaceId ?? "",
      "--json",
    ]);
    expect(created.code, created.stderr).toBe(0);
    const sessionId = /"sessionId":"([^"]+)"/u.exec(
      JSON.stringify(parseLastJsonLine(created.stdout)),
    )?.[1];
    expect(sessionId).toBeDefined();
    const attached = runBuiltCli(node, [
      "session",
      "attach",
      sessionId ?? "",
      "--no-follow",
      "--json",
    ]);
    expect(attached.code, attached.stderr).toBe(0);
    const frames = attached.stdout
      .trim()
      .split("\n")
      .map((line) => sessionAttachFrameSchema.parse(JSON.parse(line)));
    expect(frames.map((frame) => frame.kind)).toEqual([
      "attached",
      "synchronized",
    ]);
    expect(frames[0]?.data).toMatchObject({
      epoch: node.ready.instanceId,
      mode: "snapshot",
      sessionId,
    });
    const missing = runBuiltCli(node, [
      "session",
      "attach",
      "session_missing",
      "--no-follow",
      "--json",
    ]);
    expect(missing.code).toBe(66);
    expect(missing.stderr).toContain("resource_not_found");
    await callShutdownThroughSdk(node);
    expect(await waitForExit(node.child)).toBe(0);
  });

  it("detects harnesses and reports the Skills scope unavailable when this test Node cannot contain the CLI, through the built CLI", async () => {
    // Off Linux the scope reads unsupported; on Linux this Node has no process host, so the read fails closed.
    const reason = process.platform === "linux" ? "failed" : "unsupported";
    const fakes = await mkdtemp(join(tmpdir(), "m-detect-"));
    runtimeRoots.add(fakes);
    const { bin, home } = await installDetectFakes(fakes);
    const node = await startNode(undefined, {
      environment: { ["HOME"]: home, ["PATH"]: `${bin}:/usr/bin:/bin` },
    });
    const detected = runBuiltCli(node, ["agents", "detect", "--json"]);
    expect(detected.code, detected.stderr).toBe(70);
    expect(parseLastJsonLine(detected.stdout)).toEqual({
      error: {
        code: "failed",
        message: `The user Skills folders are unavailable: ${reason}.`,
        retryable: false,
      },
      ok: false,
      result: {
        command: "agents.detect",
        result: {
          harnesses: [
            { folders: [], found: true, id: "claude-code", version: "2.1.0" },
            { folders: [], found: true, id: "codex-cli", version: "2.1.0" },
          ],
          method: "agents.detect",
          scopes: { user: { reason, status: "unavailable" } },
        },
      },
    });
    expect(detected.stdout).not.toContain(fakes);
    const project = runBuiltCli(node, [
      "agents",
      "detect",
      "--project",
      "project_01",
      "--json",
    ]);
    expect(project.code).toBe(64);
    await callShutdownThroughSdk(node);
    expect(await waitForExit(node.child)).toBe(0);
  });

  it("shares durable multi-repository project workspaces across the built CLI and SDK", async () => {
    const node = await startNode();
    const primaryRoot = await initializeGitRepository(node.root, "primary");
    const attachedRoot = await initializeGitRepository(node.root, "attached");
    const commandId = "command_integration_project_register";
    const registration = runBuiltCli(node, [
      "project",
      "register",
      primaryRoot,
      "--name",
      "Primary",
      "--command-id",
      commandId,
      "--json",
    ]);
    expect(registration.code, registration.stderr).toBe(0);
    expect(registration.stderr).toBe("");
    expect(Buffer.byteLength(registration.stdout, "utf8")).toBeLessThanOrEqual(
      768,
    );
    const registrationOutput = parseLastJsonLine(registration.stdout);
    if (
      !Predicate.isObject(registrationOutput) ||
      !Predicate.isObject(registrationOutput.result)
    ) {
      throw new TypeError("The project registration CLI output is invalid.");
    }
    const registrationSummary = registrationOutput.result.result;
    if (!Predicate.isObject(registrationSummary)) {
      throw new TypeError("The project registration summary is invalid.");
    }
    expect(registrationSummary).toMatchObject({ delivery: "new" });

    const receipt = runBuiltCli(node, ["receipt", "show", commandId, "--json"]);
    expect(receipt.code, receipt.stderr).toBe(0);
    const receiptOutput = parseLastJsonLine(receipt.stdout);
    if (
      !Predicate.isObject(receiptOutput) ||
      !Predicate.isObject(receiptOutput.result)
    ) {
      throw new TypeError("The command receipt CLI output is invalid.");
    }
    const recovered = receiptGetResultSchema.parse(receiptOutput.result.result);
    if (!Predicate.isObject(recovered.result)) {
      throw new TypeError("The project registration receipt is invalid.");
    }
    const registered = projectRegisterResultSchema.parse({
      ...recovered.result,
      delivery: registrationSummary.delivery,
      method: "project.register",
      receipt: recovered.receipt,
    });
    expect(registered.receipt).toMatchObject({ commandId });
    expect(registered.checkoutFolder.ownership).toEqual({
      cleanup: "never",
      kind: "canonical",
    });
    expect(JSON.stringify(registered)).not.toContain(primaryRoot);
    expect(JSON.stringify(registered)).not.toContain(".git");

    const duplicate = runBuiltCli(node, [
      "project",
      "register",
      primaryRoot,
      "--name",
      "Primary",
      "--command-id",
      commandId,
      "--json",
    ]);
    expect(duplicate.code, duplicate.stderr).toBe(0);
    expect(Buffer.byteLength(duplicate.stdout, "utf8")).toBeLessThanOrEqual(
      768,
    );
    const duplicateOutput = parseLastJsonLine(duplicate.stdout);
    if (
      !Predicate.isObject(duplicateOutput) ||
      !Predicate.isObject(duplicateOutput.result)
    ) {
      throw new TypeError("The duplicate registration CLI output is invalid.");
    }
    expect(duplicateOutput.result.result).toMatchObject({
      delivery: "duplicate",
      projectId: registered.project.id,
      receipt: { receiptId: registered.receipt.receiptId },
    });
    expect(recovered).toEqual({
      method: "receipt.get",
      receipt: registered.receipt,
      result: {
        checkoutFolder: registered.checkoutFolder,
        project: registered.project,
        repository: registered.repository,
        workspace: registered.workspace,
      },
    });

    const attachment = runBuiltCli(node, [
      "workspace",
      "repository",
      "attach",
      attachedRoot,
      "--workspace",
      registered.workspace.id,
      "--expected-revision",
      registered.workspace.revision,
      "--name",
      "Attached",
      "--command-id",
      "command_integration_repository_attach",
      "--json",
    ]);
    expect(attachment.code, attachment.stderr).toBe(0);
    expect(Buffer.byteLength(attachment.stdout, "utf8")).toBeLessThanOrEqual(
      768,
    );
    const attachmentOutput = parseLastJsonLine(attachment.stdout);
    if (
      !Predicate.isObject(attachmentOutput) ||
      !Predicate.isObject(attachmentOutput.result)
    ) {
      throw new TypeError("The repository attachment CLI output is invalid.");
    }
    const attachmentSummary = attachmentOutput.result.result;
    expect(attachmentSummary).toMatchObject({
      delivery: "new",
      workspaceId: registered.workspace.id,
      workspaceRevision: "2",
    });
    if (!Predicate.isObject(attachmentSummary)) {
      throw new TypeError("The repository attachment summary is invalid.");
    }

    const client = createSdkNodeClient(node);
    await expect(
      client.showProject(
        { projectId: registered.project.id },
        { messageId: "request_integration_project_show" },
      ),
    ).resolves.toMatchObject({
      project: { id: registered.project.id },
      repositories: [
        { id: registered.repository.id },
        { id: attachmentSummary.repositoryId },
      ],
    });
    await expect(
      client.showWorkspace(
        { workspaceId: registered.workspace.id },
        { messageId: "request_integration_workspace_show" },
      ),
    ).resolves.toMatchObject({
      checkoutFolders: [
        { role: "primary" },
        {
          ownership: { cleanup: "unregister-only", kind: "imported" },
          role: "attached",
        },
      ],
      workspace: { revision: "2" },
    });
    await expect(
      client.showProject(
        { projectId: "project_missing" },
        { messageId: "request_integration_project_missing" },
      ),
    ).rejects.toMatchObject({
      code: "remote_error",
      remoteError: { code: "resource_not_found" },
    });
    await expect(
      client.getReceipt(
        { commandId: "command_missing" },
        { messageId: "request_integration_receipt_missing" },
      ),
    ).rejects.toMatchObject({
      code: "remote_error",
      remoteError: { code: "resource_not_found" },
    });
    await expect(callStatusThroughSdk(node)).resolves.toMatchObject({
      lifecycle: "ready",
    });
    await callShutdownThroughSdk(node);
    expect(await waitForExit(node.child)).toBe(0);
  });

  // A hang guard: 12.6–14.1 s at load 10.5 (10.6 s at load 6); 3× the slowest, rounded up.
  it("recovers a committed HTTP mutation receipt and data after restart", async () => {
    const node = await startNode();
    const repositoryParent = await mkdtemp(
      join(tmpdir(), "maia-unknown-outcome-repository-"),
    );
    runtimeRoots.add(repositoryParent);
    const repositoryRoot = await initializeGitRepository(
      repositoryParent,
      "repository",
    );
    const commandId = "command_integration_lost_response";
    await expect(
      createSdkNodeClient(node).registerProject(
        {
          commandId,
          expectedRevision: "0",
          name: "Restart recovery",
          rootPath: repositoryRoot,
        },
        { messageId: "request_integration_restart_recovery" },
      ),
    ).resolves.toMatchObject({ delivery: "new", method: "project.register" });

    const recoveredReceipt = runBuiltCli(node, [
      "receipt",
      "show",
      commandId,
      "--json",
    ]);
    expect(recoveredReceipt.code, recoveredReceipt.stderr).toBe(0);
    const receiptEnvelope = parseLastJsonLine(recoveredReceipt.stdout);
    if (
      !Predicate.isObject(receiptEnvelope) ||
      !Predicate.isObject(receiptEnvelope.result)
    ) {
      throw new TypeError("The recovered receipt output is invalid.");
    }
    const receipt = receiptGetResultSchema.parse(receiptEnvelope.result.result);
    if (!Predicate.isObject(receipt.result)) {
      throw new TypeError("The recovered mutation result is invalid.");
    }
    const registered = projectRegisterResultSchema.parse({
      ...receipt.result,
      delivery: "new",
      method: "project.register",
      receipt: receipt.receipt,
    });

    const replay = runBuiltCli(node, [
      "project",
      "register",
      repositoryRoot,
      "--name",
      "Restart recovery",
      "--command-id",
      commandId,
      "--json",
    ]);
    expect(replay.code, replay.stderr).toBe(0);
    expect(parseLastJsonLine(replay.stdout)).toMatchObject({
      ok: true,
      result: {
        command: "project.register",
        result: {
          delivery: "duplicate",
          projectId: registered.project.id,
          receipt: { receiptId: registered.receipt.receiptId },
        },
      },
    });

    await callShutdownThroughSdk(node);
    expect(await waitForExit(node.child)).toBe(0);
    const restarted = await startNode(node.root);
    const commands = [
      ["project", "list", "--json"],
      ["project", "show", registered.project.id, "--json"],
      ["workspace", "list", "--project", registered.project.id, "--json"],
      ["workspace", "show", registered.workspace.id, "--json"],
      ["receipt", "show", commandId, "--json"],
    ] as const;
    const outputs = commands.map((arguments_) =>
      runBuiltCli(restarted, arguments_),
    );
    outputs.forEach((output) => {
      expect(output.code, output.stderr).toBe(0);
      expect(parseLastJsonLine(output.stdout)).toMatchObject({ ok: true });
    });
    expect(parseLastJsonLine(outputs[0]?.stdout ?? "")).toMatchObject({
      result: { result: { items: [{ id: registered.project.id }] } },
    });
    expect(parseLastJsonLine(outputs[3]?.stdout ?? "")).toMatchObject({
      result: {
        result: {
          workspace: { id: registered.workspace.id },
        },
      },
    });
    await callShutdownThroughSdk(restarted);
    expect(await waitForExit(restarted.child)).toBe(0);
  }, 45_000);

  it("starts under the [node] table, and ignores the variable that set a key up to canary 65", async () => {
    const root = await mkdtemp(join(tmpdir(), "m-"));
    const home = await mkdtemp(join(tmpdir(), "m-own-home-"));
    runtimeRoots.add(home);
    await writeFile(
      join(home, "config.toml"),
      `${builtNodeConfig}headless_approvals = "off"\nmax_active_sessions = 3\ndefault_account_sessions = 5\n[runtime]\nroot = ${JSON.stringify(root)}\n`,
    );
    const node = await startNode(root, {
      environment: {
        ["MAIA_HOME"]: home,
        ["MAIA_NODE_MAX_ACTIVE_SESSIONS"]: "4",
      },
    });
    const status = await call(node, "node.status");
    expect(status.payload).toMatchObject({
      result: {
        admissionCaps: { defaultAccountSessions: 5, maximumActiveSessions: 3 },
        headlessApprovals: "off",
      },
    });
    expect(node.stderr()).not.toContain("MAIA_NODE_MAX_ACTIVE_SESSIONS");
    await call(node, "node.shutdown");
    expect(await waitForExit(node.child)).toBe(0);
  });

  it("proves readiness, status, shutdown, cleanup, and local observability", async () => {
    const node = await startNode();
    if (process.platform !== "win32") {
      const runtimeMetadata = await stat(node.runtimeDirectory);
      const credentialMetadata = await stat(
        join(node.runtimeDirectory, "auth.token"),
      );
      expect(runtimeMetadata.mode & 0o777).toBe(0o700);
      expect(credentialMetadata.mode & 0o777).toBe(0o600);
      const lockPath = join(node.runtimeDirectory, "instance.lock");
      const lockMetadata = await stat(lockPath);
      expect(lockMetadata.mode & 0o777).toBe(0o700);
      const ownerEntries = await readdir(lockPath);
      expect(ownerEntries).toHaveLength(1);
      const ownerMetadata = await stat(
        join(lockPath, ownerEntries[0] ?? "missing"),
      );
      expect(ownerMetadata.mode & 0o777).toBe(0o600);
    }
    const statusResponse = await call(node, "node.status");
    expect(statusResponse.payload).toMatchObject({
      ok: true,
      result: {
        instanceId: node.ready.instanceId,
        lifecycle: "ready",
        method: "node.status",
        storage: {
          integrity: "ok",
          journalMode: "wal",
          schemaTag: `maia.node-storage/v${LATEST_SCHEMA_VERSION.toString()}`,
          schemaVersion: LATEST_SCHEMA_VERSION,
        },
      },
    });
    const shutdownResponse = await call(node, "node.shutdown");
    expect(shutdownResponse.payload).toMatchObject({
      ok: true,
      result: { accepted: true, method: "node.shutdown" },
    });
    expect(await waitForExit(node.child)).toBe(0);
    await expectMissing(join(node.runtimeDirectory, "auth.token"));
    await expectMissing(join(node.runtimeDirectory, "instance.lock"));
    if (process.platform !== "win32") {
      const metadata = await stat(node.observabilityPath);
      const mode = metadata.mode & 0o777;
      expect(mode).toBe(0o600);
    }
    const telemetry = await readFile(node.observabilityPath, "utf8");
    expect(telemetry).not.toContain(node.credential);
    const records = telemetry
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(records).toContainEqual(
      expect.objectContaining({ recordType: "log" }),
    );
    expect(records).toContainEqual(
      expect.objectContaining({ recordType: "trace" }),
    );
    const metricSnapshot = records.findLast(
      (record) => record.recordType === "metric-snapshot",
    );
    if (
      metricSnapshot === undefined ||
      !Array.isArray(metricSnapshot.metrics)
    ) {
      throw new Error("The final metric snapshot is missing.");
    }
    const metricTimestamp = metricSnapshot.timestamp;
    const metrics: readonly unknown[] = records
      .filter(
        (record) =>
          record.recordType === "metric-snapshot" &&
          record.timestamp === metricTimestamp,
      )
      .flatMap((record): unknown[] =>
        Array.isArray(record.metrics) ? (record.metrics as unknown[]) : [],
      );
    STARTUP_PHASES.forEach((phase) => {
      const phaseMetrics = metrics.filter(
        (metric) =>
          Predicate.isObject(metric) &&
          metric.id === "maia_node_startup_phase_duration_ms" &&
          Predicate.isObject(metric.attributes) &&
          metric.attributes.phase === phase,
      );
      expect(phaseMetrics, JSON.stringify(metrics)).toHaveLength(1);
      const phaseMetric = phaseMetrics[0];
      if (
        !Predicate.hasProperty(phaseMetric, "state") ||
        !Predicate.isObject(phaseMetric.state) ||
        !Predicate.hasProperty(phaseMetric.state, "count") ||
        !Predicate.hasProperty(phaseMetric, "type")
      ) {
        throw new TypeError("A startup phase metric state is invalid.");
      }
      expect(phaseMetric.type).toBe("Histogram");
      expect(phaseMetric.state.count).toBe(1);
    });
    expect([...parseStartupPhaseDurations(records).keys()]).toEqual(
      STARTUP_PHASES,
    );
    const traces = records.filter((record) => record.recordType === "trace");
    const runtimeTrace = traces.find(
      (record) => record.name === "maia.node.runtime",
    );
    expect(runtimeTrace).toBeDefined();
    expect(runtimeTrace).not.toHaveProperty("parentSpanId");
    const desktopTrace = traces.find(
      (record) => record.name === "maia.node.desktop",
    );
    expect(desktopTrace).toEqual(
      expect.objectContaining({ parentSpanId: expect.any(String) }),
    );
    const requestTraces = traces.filter(
      (record) => record.name === "maia.node.http.request",
    );
    expect(requestTraces.length).toBeGreaterThan(0);
    expect(
      requestTraces.every((record) => record.parentSpanId === undefined),
    ).toBe(true);
    const spanIds = new Set(traces.map((record) => record.spanId));
    const orphanedTraces = traces.filter(
      (record) =>
        record.parentSpanId !== undefined && !spanIds.has(record.parentSpanId),
    );
    expect(orphanedTraces, JSON.stringify(orphanedTraces)).toEqual([]);
  });

  // Raw local-IPC framing, partial-connection, and dual-socket saturation
  // cases retired with the production listener. Node API tests exercise
  // HTTP/WebSocket security and pressure behavior.

  it("enforces one owner per profile while the owner remains healthy", async () => {
    const owner = await startNode();
    await waitForFileCreation(owner.runtimeDirectory, "events.ndjson");
    const contender = spawnNode(owner.root);
    const output = await waitForProcessOutput(contender);
    expect(output.code).toBe(75);
    expect(output.stdout).toBe("");
    expect(parseLastJsonLine(output.stderr)).toMatchObject({
      error: { code: "already_running", retryable: true },
      ok: false,
    });
    const ownerTelemetry = await readFile(owner.observabilityPath, "utf8");
    expect(ownerTelemetry).not.toContain('"outcome":"failure"');
    const ownerStatus = await call(owner, "node.status");
    expect(ownerStatus.payload).toMatchObject({
      ok: true,
    });
    await call(owner, "node.shutdown");
    expect(await waitForExit(owner.child)).toBe(0);
  });

  it("exits promptly with its error when a Desktop-owned Node cannot take the profile", async () => {
    const owner = await startNode();
    await waitForFileCreation(owner.runtimeDirectory, "events.ndjson");
    const contender = spawnNode(owner.root, { parentPipe: true });
    const stderr = collectStream(contender, "stderr");
    const code = await withDeadline(
      waitForExit(contender),
      PROCESS_DEADLINE_MS,
      "Desktop-owned contender exit",
    );
    expect(code).toBe(75);
    expect(parseLastJsonLine(stderr.read())).toMatchObject({
      error: { code: "already_running", retryable: true },
      ok: false,
    });
    await call(owner, "node.shutdown");
    expect(await waitForExit(owner.child)).toBe(0);
  });

  it("retains profile ownership until a timed-out physical write settles", async () => {
    const root = await mkdtemp(join(tmpdir(), "m-"));
    runtimeRoots.add(root);
    const child = spawnNode(root, { telemetryWriteBarrier: true });
    const stderr = collectStream(child, "stderr");
    const ready = await waitForReadiness(child, stderr.read);
    const owner = await completeRunningNode({
      child,
      ready,
      root,
      stderr: stderr.read,
    });
    const barrier = await waitForFileCreation(
      owner.runtimeDirectory,
      "events.ndjson.physical-write.barrier",
    );
    await call(owner, "node.shutdown");
    await waitForStreamText({
      channel: "stderr",
      child: owner.child,
      expected: "maia.node.lock_retained_for_unsettled_telemetry",
      read: owner.stderr,
    });
    expect(owner.child.exitCode).toBeNull();

    const contender = spawnNode(root);
    const output = await waitForProcessOutput(contender);
    expect(output.code).toBe(75);
    expect(parseLastJsonLine(output.stderr)).toMatchObject({
      error: { code: "already_running" },
      ok: false,
    });

    await writeFile(
      join(owner.runtimeDirectory, "events.ndjson.physical-write.release"),
      "released\n",
      { encoding: "utf8", flag: "wx", mode: 0o600 },
    );
    expect(await waitForExit(owner.child)).toBe(0);
    await expect(access(barrier)).resolves.toBeUndefined();
    await expect(
      access(join(owner.runtimeDirectory, "instance.lock")),
    ).resolves.toBeUndefined();

    const recovered = await startNodeInRoot(root);
    await call(recovered, "node.shutdown");
    expect(await waitForExit(recovered.child)).toBe(0);
  });

  it.runIf(process.platform !== "win32")(
    "preserves a live owner when contention also contains a stale owner",
    async () => {
      const owner = await startNode();
      const staleOwner = {
        instanceId: "instance_stale_mixed_contender",
        pid: 2_147_483_647,
        startedAt: owner.ready.startedAt,
      };
      const lockPath = join(owner.runtimeDirectory, "instance.lock");
      await writeFile(
        join(lockPath, `${staleOwner.instanceId}.owner.json`),
        `${JSON.stringify(staleOwner)}\n`,
        { encoding: "utf8", flag: "wx", mode: 0o600 },
      );

      const contender = spawnNode(owner.root);
      const output = await waitForProcessOutput(contender);
      expect(output.code).toBe(75);
      expect(parseLastJsonLine(output.stderr)).toMatchObject({
        error: { code: "already_running" },
        ok: false,
      });
      expect(await readdir(lockPath)).toHaveLength(2);
      const ownerStatus = await call(owner, "node.status");
      expect(ownerStatus.payload).toMatchObject({
        ok: true,
      });

      await call(owner, "node.shutdown");
      expect(await waitForExit(owner.child)).toBe(0);
      const recovered = await startNodeInRoot(owner.root);
      const recoveredStatus = await call(recovered, "node.status");
      expect(recoveredStatus.payload).toMatchObject({
        ok: true,
      });
      await call(recovered, "node.shutdown");
      expect(await waitForExit(recovered.child)).toBe(0);
    },
  );

  it("recovers stale lock, credential, and discovery state after a hard crash", async () => {
    const crashed = await startNode();
    crashed.child.kill("SIGKILL");
    await waitForExit(crashed.child);
    await expect(
      access(join(crashed.runtimeDirectory, "instance.lock")),
    ).resolves.toBeUndefined();
    await expect(
      access(join(crashed.runtimeDirectory, "auth.token")),
    ).resolves.toBeUndefined();

    const recovered = await startStaleLockContenders(crashed.root, 8);
    expect(recovered.ready.instanceId).not.toBe(crashed.ready.instanceId);
    const recoveredStatus = await call(recovered, "node.status");
    expect(recoveredStatus.payload).toMatchObject({
      ok: true,
    });
    await call(recovered, "node.shutdown");
    expect(await waitForExit(recovered.child)).toBe(0);
  });

  it("recovers multiple stale owners left by interrupted contention", async () => {
    const crashed = await startNode();
    crashed.child.kill("SIGKILL");
    await waitForExit(crashed.child);
    const extraOwner = {
      instanceId: "instance_interrupted_contender",
      pid: crashed.ready.pid,
      startedAt: crashed.ready.startedAt,
    };
    await writeFile(
      join(
        crashed.runtimeDirectory,
        "instance.lock",
        `${extraOwner.instanceId}.owner.json`,
      ),
      `${JSON.stringify(extraOwner)}\n`,
      { encoding: "utf8", flag: "wx", mode: 0o600 },
    );

    const recovered = await startStaleLockContenders(crashed.root, 8);
    expect(recovered.ready.instanceId).not.toBe(crashed.ready.instanceId);
    const recoveredStatus = await call(recovered, "node.status");
    expect(recoveredStatus.payload).toMatchObject({ ok: true });
    await call(recovered, "node.shutdown");
    expect(await waitForExit(recovered.child)).toBe(0);
  });

  it("recovers an interrupted empty lock claim", async () => {
    const crashed = await startNode();
    crashed.child.kill("SIGKILL");
    await waitForExit(crashed.child);
    const lockPath = join(crashed.runtimeDirectory, "instance.lock");
    const ownerEntries = await readdir(lockPath);
    expect(ownerEntries).toHaveLength(1);
    await unlink(join(lockPath, ownerEntries[0] ?? "missing"));

    const recovered = await startStaleLockContenders(crashed.root, 8);
    const recoveredStatus = await call(recovered, "node.status");
    expect(recoveredStatus.payload).toMatchObject({
      ok: true,
    });
    await call(recovered, "node.shutdown");
    expect(await waitForExit(recovered.child)).toBe(0);
  });

  it.runIf(process.platform !== "win32")(
    "recovers a real crashed prepared claim and preserves a live claimant",
    async () => {
      const root = await mkdtemp(join(tmpdir(), "m-"));
      runtimeRoots.add(root);
      const runtimeDirectoryCreated = waitForRuntimeDirectoryCreation(root);
      const crashed = spawnNode(root, { preparedClaimBarrier: true });
      const crashedPid = requireChildPid(crashed);
      const runtimeDirectory = await runtimeDirectoryCreated;
      await waitForFileCreation(
        runtimeDirectory,
        `instance.lock.prepared-${String(crashedPid)}.barrier`,
      );
      const crashedClaim = await findPreparedClaimForPid(
        runtimeDirectory,
        crashedPid,
      );
      crashed.kill("SIGKILL");
      await waitForExit(crashed);

      const live = spawnNode(root, { preparedClaimBarrier: true });
      const livePid = requireChildPid(live);
      await waitForFileCreation(
        runtimeDirectory,
        `instance.lock.prepared-${String(livePid)}.barrier`,
      );
      const liveClaim = await findPreparedClaimForPid(
        runtimeDirectory,
        livePid,
      );
      await expectMissing(crashedClaim);

      const recovered = await startNodeInRoot(root);
      await expect(access(liveClaim)).resolves.toBeUndefined();
      const recoveredStatus = await call(recovered, "node.status");
      expect(recoveredStatus.payload).toMatchObject({
        ok: true,
      });
      live.kill("SIGKILL");
      await waitForExit(live);
      await call(recovered, "node.shutdown");
      expect(await waitForExit(recovered.child)).toBe(0);

      const finalRecovery = await startNodeInRoot(root);
      await expectMissing(liveClaim);
      await call(finalRecovery, "node.shutdown");
      expect(await waitForExit(finalRecovery.child)).toBe(0);
    },
  );

  it.runIf(process.platform !== "win32")(
    "rejects a symlink runtime root without modifying its target",
    async () => {
      const parent = await mkdtemp(join(tmpdir(), "m-root-"));
      runtimeRoots.add(parent);
      const target = join(parent, "target");
      const link = join(parent, "runtime-link");
      await mkdir(target, { mode: 0o700 });
      await symlink(target, link);

      const output = await waitForProcessOutput(spawnNode(link));
      expect(output.code).toBe(70);
      expect(output.stdout).toBe("");
      expect(parseLastJsonLine(output.stderr)).toMatchObject({
        error: { code: "path_invalid", retryable: false },
        ok: false,
      });
      expect(await readdir(target)).toEqual([]);
    },
  );

  it.runIf(process.platform !== "win32")(
    "cleans a completed sibling when parallel acquisition is interrupted",
    async () => {
      const root = await mkdtemp(join(tmpdir(), "m-"));
      runtimeRoots.add(root);
      const runtimeDirectoryCreated = waitForRuntimeDirectoryCreation(root);
      const child = spawnNode(root, { databaseAcquisitionBarrier: true });
      const stdout = collectStream(child, "stdout");
      const runtimeDirectory = await runtimeDirectoryCreated;
      const barrierPath = join(
        runtimeDirectory,
        "database-acquisition.barrier",
      );
      await Promise.all([
        waitForFileCreation(runtimeDirectory, "database-acquisition.barrier"),
        waitForFileCreation(runtimeDirectory, "auth.token"),
      ]);

      child.kill("SIGTERM");
      expect(await waitForExit(child)).toBe(0);
      expect(stdout.read()).toBe("");
      await expectMissing(join(runtimeDirectory, "auth.token"));
      await expectMissing(join(runtimeDirectory, "instance.lock"));
      await expectMissing(join(runtimeDirectory, "node.sock"));
      await expectMissing(barrierPath);

      const recovered = await startNode(root);
      await expect(callStatusThroughSdk(recovered)).resolves.toMatchObject({
        lifecycle: "ready",
        method: "node.status",
      });
      await callShutdownThroughSdk(recovered);
      expect(await waitForExit(recovered.child)).toBe(0);
    },
  );

  it.runIf(process.platform !== "win32")(
    "cleans authority artifacts when interrupted during startup",
    async () => {
      const root = await mkdtemp(join(tmpdir(), "m-"));
      runtimeRoots.add(root);
      const runtimeDirectoryCreated = waitForRuntimeDirectoryCreation(root);
      const child = spawnNode(root, { startupBarrier: true });
      const stdout = collectStream(child, "stdout");
      const runtimeDirectory = await runtimeDirectoryCreated;
      const barrierPath = await waitForFileCreation(
        runtimeDirectory,
        "startup.barrier",
      );

      await expect(
        access(join(runtimeDirectory, "auth.token")),
      ).resolves.toBeUndefined();
      await expect(
        access(join(runtimeDirectory, "instance.lock")),
      ).resolves.toBeUndefined();
      await expectMissing(join(runtimeDirectory, "node.sock"));
      await expectMissing(join(runtimeDirectory, "control.sock"));

      child.kill("SIGTERM");
      expect(await waitForExit(child)).toBe(0);
      expect(stdout.read()).toBe("");
      await expectMissing(join(runtimeDirectory, "auth.token"));
      await expectMissing(join(runtimeDirectory, "instance.lock"));
      await expectMissing(join(runtimeDirectory, "node.sock"));
      await expectMissing(barrierPath);
      const telemetry = await readFile(
        join(runtimeDirectory, "events.ndjson"),
        "utf8",
      );
      expect(telemetry).not.toContain("draining.forced");
    },
  );

  it.runIf(process.platform !== "win32")(
    "cleans HTTP authority after SIGTERM and records the actual transition",
    async () => {
      const node = await startNode();
      node.child.kill("SIGTERM");
      expect(await waitForExit(node.child)).toBe(0);
      await expectMissing(join(node.runtimeDirectory, "auth.token"));
      await expectMissing(join(node.runtimeDirectory, "connection.json"));
      await expectMissing(join(node.runtimeDirectory, "instance.lock"));
      await expectMissing(join(node.runtimeDirectory, "node.sock"));
      await expectMissing(join(node.runtimeDirectory, "control.sock"));
      await expect(access(node.observabilityPath)).resolves.toBeUndefined();
      const telemetry = await readFile(node.observabilityPath, "utf8");
      expect(telemetry).toContain("ready->draining");
      expect(telemetry).not.toContain("draining.forced");
      const outcomes = new Set(
        telemetry
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line) as Record<string, unknown>)
          .filter(
            (record) =>
              record.recordType === "trace" &&
              record.name === "maia.node.runtime",
          )
          .map((record) => record.outcome),
      );
      expect(outcomes).toEqual(new Set(["interrupted"]));
    },
  );

  it("drains the built Node when its Desktop parent pipe closes", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const node = yield* Effect.promise(() =>
          startNode(undefined, { parentPipe: true }),
        );
        yield* Effect.sync(() => node.child.stdin?.end());
        const code = yield* Effect.promise(() => waitForExit(node.child)).pipe(
          Effect.timeout(PROCESS_DEADLINE_MS),
        );
        expect(code).toBe(0);
        yield* Effect.promise(() =>
          expectMissing(join(node.runtimeDirectory, "connection.json")),
        );
        yield* Effect.promise(() =>
          expectMissing(join(node.runtimeDirectory, "auth.token")),
        );
        yield* Effect.promise(() =>
          expectMissing(join(node.runtimeDirectory, "instance.lock")),
        );
        const telemetry = yield* Effect.promise(() =>
          readFile(node.observabilityPath, "utf8"),
        );
        expect(telemetry).toContain("ready->draining");
        expect(telemetry).not.toContain("draining.forced");
      }),
    ));

  it("drains a Desktop child whose owner disappears during startup", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const root = yield* Effect.promise(() => mkdtemp(join(tmpdir(), "m-")));
        runtimeRoots.add(root);
        const directoryCreated = waitForRuntimeDirectoryCreation(root);
        const child = spawnNode(root, {
          parentPipe: true,
          startupBarrier: true,
        });
        const runtimeDirectory = yield* Effect.promise(() => directoryCreated);
        yield* Effect.promise(() =>
          waitForFileCreation(runtimeDirectory, "startup.barrier"),
        );
        yield* Effect.sync(() => child.stdin?.end());
        expect(
          yield* Effect.promise(() => waitForExit(child)).pipe(
            Effect.timeout(PROCESS_DEADLINE_MS),
          ),
        ).toBe(0);
        yield* Effect.promise(() =>
          expectMissing(join(runtimeDirectory, "auth.token")),
        );
        yield* Effect.promise(() =>
          expectMissing(join(runtimeDirectory, "instance.lock")),
        );
        yield* Effect.promise(() =>
          expectMissing(join(runtimeDirectory, "startup.barrier")),
        );
      }),
    ));

  it("leaves a standalone Node running when unowned stdin closes", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const node = yield* Effect.promise(() =>
          startNode(undefined, { parentPipe: false }),
        );
        yield* Effect.sync(() => node.child.stdin?.end());
        const status = yield* Effect.promise(() => callStatusThroughSdk(node));
        expect(status).toMatchObject({ lifecycle: "ready" });
        yield* Effect.promise(() => callShutdownThroughSdk(node));
        expect(yield* Effect.promise(() => waitForExit(node.child))).toBe(0);
      }),
    ));

  it.runIf(process.env.MAIA_NODE_PERFORMANCE_TEST === "1")(
    "keeps 30 real startup and authenticated-status runs within budget",
    async () => {
      const runs = Array.from({ length: 30 }, (_, index) => index);
      const bootstrapSamples = runs.map(() => {
        const startedAt = performance.now();
        const result = spawnSync(
          process.execPath,
          [NODE_BIN_PATH, "--json", "--version"],
          {
            encoding: "utf8",
            env: UNCACHED_ENVIRONMENT,
            maxBuffer: PROCESS_MAX_OUTPUT_BYTES,
            timeout: PROCESS_DEADLINE_MS,
          },
        );
        const elapsed = performance.now() - startedAt;
        expect(result.error).toBeUndefined();
        expect(result.signal).toBeNull();
        expect(result.status, result.stderr).toBe(0);
        expect(JSON.parse(result.stdout)).toMatchObject({
          ok: true,
          result: { command: "version", name: "maia-node" },
        });
        return elapsed;
      });
      const samples: number[] = [];
      const cliStatusSamples: number[] = [];
      const cliStatusOutputBytes: number[] = [];
      const sdkStatusSamples: number[] = [];
      const startupPhaseSamples = new Map<StartupPhase, number[]>(
        STARTUP_PHASES.map((phase) => [phase, []]),
      );
      await runs.reduce<Promise<void>>(async (previous) => {
        await previous;
        const root = await mkdtemp(join(tmpdir(), "m-"));
        runtimeRoots.add(root);
        const startedAt = performance.now();
        const node = await startNodeInRoot(root);
        const sdkStartedAt = performance.now();
        const statusResponse = await callStatusThroughSdk(node);
        sdkStatusSamples.push(performance.now() - sdkStartedAt);
        const elapsed = performance.now() - startedAt;
        expect(statusResponse).toMatchObject({ method: "node.status" });
        samples.push(elapsed);
        const cliStartedAt = performance.now();
        const cliStatus = readStatusThroughBuiltCli(node);
        cliStatusSamples.push(performance.now() - cliStartedAt);
        cliStatusOutputBytes.push(Buffer.byteLength(cliStatus.stdout, "utf8"));
        expect(cliStatus.code, cliStatus.stderr).toBe(0);
        expect(parseLastJsonLine(cliStatus.stdout)).toMatchObject({
          ok: true,
          result: { command: "status" },
        });
        await callShutdownThroughSdk(node);
        expect(await waitForExit(node.child)).toBe(0);
        const phaseDurations = await readStartupPhaseDurations(
          node.observabilityPath,
        );
        STARTUP_PHASES.forEach((phase) => {
          const values = startupPhaseSamples.get(phase);
          const duration = phaseDurations.get(phase);
          if (values === undefined || duration === undefined) {
            throw new Error("The startup phase sample is incomplete.");
          }
          values.push(duration);
        });
      }, Promise.resolve());
      const bootstrap = summarizeSamples(bootstrapSamples);
      const authenticatedReadiness = summarizeSamples(samples);
      const cliStatus = summarizeSamples(cliStatusSamples);
      const sdkStatus = summarizeSamples(sdkStatusSamples);
      const startupPhases = STARTUP_PHASES.map((phase) => {
        const values = startupPhaseSamples.get(phase) ?? [];
        return { phase, summary: summarizeSamples(values) };
      });
      await writeStartupBenchmarkEvidence({
        authenticatedReadiness,
        bootstrap,
        cliStatus,
        cliStatusOutputBytes,
        sdkStatus,
        startupPhases,
      });
      process.stdout.write(
        `maia-node bootstrap performance: ${JSON.stringify(formatSampleSummary(bootstrap))}\n` +
          `maia-node authenticated readiness performance: ${JSON.stringify(formatSampleSummary(authenticatedReadiness))}\n` +
          `maia-cli authenticated status performance: ${JSON.stringify(formatSampleSummary(cliStatus))}\n` +
          `maia-cli authenticated status output bytes: ${JSON.stringify(cliStatusOutputBytes)}\n` +
          `maia-sdk authenticated status performance: ${JSON.stringify(formatSampleSummary(sdkStatus))}\n` +
          `maia-node startup phase performance: ${JSON.stringify(
            Object.fromEntries(
              startupPhases.map(({ phase, summary }) => [
                phase,
                formatSampleSummary(summary),
              ]),
            ),
          )}\n`,
      );
      expect(bootstrap.p95Ms).toBeLessThanOrEqual(BOOTSTRAP_P95_BUDGET_MS);
      expect(authenticatedReadiness.p95Ms).toBeLessThanOrEqual(
        AUTHENTICATED_READINESS_P95_BUDGET_MS,
      );
      expect(cliStatus.p95Ms).toBeLessThanOrEqual(CLI_STATUS_P95_BUDGET_MS);
      expect(
        cliStatusOutputBytes.every(
          (bytes) => bytes > 0 && bytes <= CLI_STATUS_OUTPUT_MAX_BYTES,
        ),
      ).toBe(true);
      expect(sdkStatus.p95Ms).toBeLessThanOrEqual(SDK_STATUS_P95_BUDGET_MS);
    },
    60_000,
  );
});

// Preloaded into the built Node: a ref'd timer that nothing clears, like a
// handle a command leaves open.
const LINGERING_HANDLE = "data:text/javascript,setInterval(() => {}, 2 ** 30)";

describe("maia-node process exit", () => {
  it("exits a failed command with its code while a ref'd handle lingers", async () => {
    const child = spawn(
      process.execPath,
      [
        "--import",
        LINGERING_HANDLE,
        NODE_BIN_PATH,
        "--json",
        "--no-such-option",
      ],
      { env: UNCACHED_ENVIRONMENT, stdio: ["ignore", "pipe", "pipe"] },
    );
    children.add(child);
    const stderr = collectStream(child, "stderr");
    const closed = new Promise<null | number>((resolve) => {
      child.once("close", resolve);
    });
    expect(
      await withDeadline(closed, PROCESS_DEADLINE_MS, "failed command exit"),
    ).toBe(64);
    expect(parseLastJsonLine(stderr.read())).toMatchObject({
      error: { code: "invalid_argument" },
      ok: false,
    });
  });

  it("restarts with intact storage after a failed Desktop leaves a telemetry write held", async () => {
    const root = await mkdtemp(join(tmpdir(), "m-"));
    runtimeRoots.add(root);
    const failed = await waitForProcessOutput(
      spawnNode(root, { reconcileFailure: true, telemetryWriteBarrier: true }),
    );
    expect(failed.code).toBe(70);
    expect(failed.stderr).toContain(
      "maia.node.lock_retained_for_unsettled_telemetry",
    );
    const runtimeDirectory = await resolveRuntimeDirectory(root);
    await expect(
      access(join(runtimeDirectory, "instance.lock")),
    ).resolves.toBeUndefined();
    // The held write was the run's first, so the run loses all its telemetry
    // and leaves no torn record for the next Node to append to.
    await expectMissing(join(runtimeDirectory, "events.ndjson"));

    const restarted = await startNodeInRoot(root);
    await call(restarted, "node.shutdown");
    expect(await waitForExit(restarted.child)).toBe(0);
    await expectMissing(join(runtimeDirectory, "instance.lock"));

    const database = new DatabaseSync(join(runtimeDirectory, "maia.sqlite"), {
      readOnly: true,
    });
    try {
      expect(
        database
          .prepare(
            "SELECT integrity_check AS integrityCheck FROM pragma_integrity_check LIMIT 1",
          )
          .get(),
      ).toEqual({ integrityCheck: "ok" });
    } finally {
      database.close();
    }
    const telemetry = await readFile(restarted.observabilityPath, "utf8");
    const records = telemetry
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as unknown);
    expect(records).toContainEqual(
      expect.objectContaining({
        message: [
          "maia.node.ready",
          { instanceId: restarted.ready.instanceId },
        ],
      }),
    );
  });
});
