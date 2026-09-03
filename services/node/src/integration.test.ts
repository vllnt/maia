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
import { createConnection, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  LOCAL_NODE_CONNECTION_DESCRIPTOR_VERSION,
  LOCAL_NODE_FRAME_HEADER_BYTES,
  LOCAL_NODE_TOKEN_LENGTH,
  localNodeConnectionDescriptorSchema,
  type LocalNodeEndpoint,
  type LocalNodeReadyRecord,
  localNodeReadyRecordSchema,
  type LocalNodeResponseEnvelope,
  localNodeResponseEnvelopeSchema,
  MAIA_PROTOCOL_VERSION,
  MAX_LOCAL_NODE_FRAME_BYTES,
  projectRegisterResultSchema,
  receiptGetResultSchema,
} from "@maiaos/protocol";
import { createLocalNodeClient } from "@maiaos/sdk";
import { connectLocalNode, createLocalNodeTransport } from "@maiaos/sdk/node";
import * as Predicate from "effect/Predicate";
import { afterEach, describe, expect, it, vi } from "vitest";

import { encodeFrame } from "./runtime/framing.js";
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
} from "./runtime/startup/testing/benchmark-evidence.js";

const NODE_BIN_PATH = fileURLToPath(
  new URL("../dist/bin/maia-node.mjs", import.meta.url),
);
const CLI_BIN_PATH = fileURLToPath(
  new URL("../../../apps/cli/dist/bin/maia.mjs", import.meta.url),
);
const PROCESS_DEADLINE_MS = 8000;
const PROCESS_MAX_OUTPUT_BYTES = 64 * 1024;
const REAL_PROCESS_TEST_TIMEOUT_MS = 15_000;

vi.setConfig({ testTimeout: REAL_PROCESS_TEST_TIMEOUT_MS });

type RunningNode = {
  readonly child: ChildProcess;
  readonly credential: string;
  readonly observabilityPath: string;
  readonly ready: LocalNodeReadyRecord;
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
  readonly connectionCapacityBarrier?: boolean;
  readonly connectionDropBarrier?: boolean;
  readonly databaseAcquisitionBarrier?: boolean;
  readonly dropMutationResponse?: boolean;
  readonly extendedFrameDeadline?: boolean;
  readonly preparedClaimBarrier?: boolean;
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
    ["MAIA_NODE_TEST_COOPERATIVE_PROCESS_FIXTURE"]: "1",
    ["MAIA_NODE_TEST_MODE"]: "1",
    ["MAIA_NODE_TEST_RUNTIME_ROOT"]: root,
    ...(options.connectionCapacityBarrier === true
      ? { ["MAIA_NODE_TEST_CONNECTION_CAPACITY_BARRIER"]: "1" }
      : {}),
    ...(options.connectionDropBarrier === true
      ? { ["MAIA_NODE_TEST_CONNECTION_DROP_BARRIER"]: "1" }
      : {}),
    ...(options.databaseAcquisitionBarrier === true
      ? { ["MAIA_NODE_TEST_DATABASE_ACQUISITION_BARRIER"]: "1" }
      : {}),
    ...(options.dropMutationResponse === true
      ? { ["MAIA_NODE_TEST_DROP_MUTATION_RESPONSE"]: "1" }
      : {}),
    ...(options.extendedFrameDeadline === true
      ? { ["MAIA_NODE_TEST_EXTENDED_FRAME_DEADLINE"]: "1" }
      : {}),
    ...(options.preparedClaimBarrier === true
      ? { ["MAIA_NODE_TEST_PREPARED_CLAIM_BARRIER"]: "1" }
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
      stdio: ["ignore", "pipe", "pipe"],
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
    3000,
    `process output ${input.expected}`,
  );

const waitForReadiness = (
  child: ChildProcess,
  stderr: () => string,
): Promise<LocalNodeReadyRecord> =>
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
          resolve(localNodeReadyRecordSchema.parse(value));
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
  readonly ready: LocalNodeReadyRecord;
  readonly root: string;
  readonly stderr: () => string;
};

const completeRunningNode = async (
  input: CompleteRunningNodeInput,
): Promise<RunningNode> => {
  const { child, ready, root, stderr } = input;
  const runtimeDirectory = await resolveRuntimeDirectory(root);
  const credentialFile = await readFile(
    join(runtimeDirectory, "auth.token"),
    "utf8",
  );
  return {
    child,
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
      2000,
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
      2000,
      "startup barrier creation",
    );
  } finally {
    closeWatcher();
  }
};

const authenticatedRequest = (
  credential: string,
  method: "node.shutdown" | "node.status",
) => ({
  authentication: {
    scheme: "maia.local.bearer/v1",
    token: credential,
  },
  request: {
    kind: "request",
    messageId: `integration_${method.replaceAll(".", "_")}`,
    payload: { method, parameters: {} },
    protocolVersion: MAIA_PROTOCOL_VERSION,
  },
});

const writeChunks = (
  socket: Socket,
  chunks: readonly Buffer[],
  index = 0,
): void => {
  const chunk = chunks[index];
  if (chunk === undefined) return;
  socket.write(chunk, () => {
    setImmediate(() => {
      writeChunks(socket, chunks, index + 1);
    });
  });
};

const decodeResponse = (
  chunks: readonly Buffer[],
): LocalNodeResponseEnvelope => {
  const frame = Buffer.concat(chunks);
  if (frame.byteLength < LOCAL_NODE_FRAME_HEADER_BYTES) {
    throw new Error("The IPC response is incomplete.");
  }
  const length = frame.readUInt32BE(0);
  const value = JSON.parse(
    frame
      .subarray(
        LOCAL_NODE_FRAME_HEADER_BYTES,
        LOCAL_NODE_FRAME_HEADER_BYTES + length,
      )
      .toString("utf8"),
  ) as unknown;
  return localNodeResponseEnvelopeSchema.parse(value);
};

const exchange = (
  address: string,
  chunks: readonly Buffer[],
): Promise<LocalNodeResponseEnvelope> =>
  withDeadline(
    new Promise((resolve, reject) => {
      const socket = createConnection(address);
      const response: Buffer[] = [];
      socket.on("connect", () => {
        writeChunks(socket, chunks);
      });
      socket.on("data", (chunk: Buffer) => response.push(chunk));
      socket.on("end", () => {
        try {
          resolve(decodeResponse(response));
        } catch (error) {
          reject(
            error instanceof Error ? error : new Error("Invalid response."),
          );
        }
      });
      socket.on("error", (error: Error) => {
        reject(error);
      });
    }),
    PROCESS_DEADLINE_MS,
    "IPC exchange",
  );

const call = (node: RunningNode, method: "node.shutdown" | "node.status") =>
  exchange(node.ready.endpoint.address, [
    encodeFrame(authenticatedRequest(node.credential, method)),
  ]);

const createSdkNodeClient = (node: RunningNode) =>
  createLocalNodeClient(
    createLocalNodeTransport({
      credentialPath: join(node.runtimeDirectory, "auth.token"),
      endpoint: node.ready.endpoint,
    }),
  );

const callStatusThroughSdk = (node: RunningNode) =>
  createSdkNodeClient(node).status({ messageId: "node_sdk_status_01" });

const callShutdownThroughSdk = (node: RunningNode) =>
  createSdkNodeClient(node).shutdown({ messageId: "node_sdk_shutdown_01" });

const holdPartialConnection = (
  address: string,
  initialChunk: Uint8Array = Buffer.from([0]),
): Promise<Socket> =>
  withDeadline(
    new Promise((resolve, reject) => {
      const socket = createConnection(address);
      const onError = (error: Error): void => {
        reject(error);
      };
      socket.once("connect", () => {
        socket.off("error", onError);
        socket.write(initialChunk);
        socket.resume();
        resolve(socket);
      });
      socket.once("error", onError);
    }),
    PROCESS_DEADLINE_MS,
    "partial IPC connection",
  );

const completePartialExchange = (
  socket: Socket,
  remainder: Uint8Array,
): Promise<LocalNodeResponseEnvelope> =>
  withDeadline(
    new Promise((resolve, reject) => {
      const response: Buffer[] = [];
      socket.on("data", (chunk: Buffer) => response.push(chunk));
      socket.once("end", () => {
        try {
          resolve(decodeResponse(response));
        } catch (error) {
          reject(
            error instanceof Error ? error : new Error("Invalid response."),
          );
        }
      });
      socket.once("error", reject);
      socket.write(remainder);
    }),
    PROCESS_DEADLINE_MS,
    "partial IPC connection completion",
  );

const attemptExcessConnection = (
  address: string,
): { readonly rejected: Promise<void>; readonly socket: Socket } => {
  const socket = createConnection(address);
  const rejected = withDeadline(
    new Promise<void>((resolve, reject) => {
      socket.once("close", () => {
        resolve();
      });
      socket.once("error", (error) => {
        if ("code" in error && error.code === "ECONNRESET") resolve();
        else reject(error);
      });
    }),
    2000,
    "excess IPC connection rejection",
  );
  socket.resume();
  return { rejected, socket };
};

const waitForSocketClose = (socket: Socket): Promise<void> => {
  if (socket.destroyed) return Promise.resolve();
  return withDeadline(
    new Promise((resolve) => {
      socket.once("close", () => {
        resolve();
      });
    }),
    1000,
    "forced socket close",
  );
};

const expectMissing = async (path: string): Promise<void> => {
  await expect(access(path)).rejects.toMatchObject({ code: "ENOENT" });
};

const controlEndpointForNode = (node: RunningNode): LocalNodeEndpoint => ({
  address:
    node.ready.endpoint.transport === "windows-pipe"
      ? `${node.ready.endpoint.address}-control`
      : join(node.runtimeDirectory, "control.sock"),
  transport: node.ready.endpoint.transport,
});

const expectEndpointUnavailable = async (
  endpoint: LocalNodeEndpoint,
): Promise<void> => {
  if (endpoint.transport === "unix") await expectMissing(endpoint.address);
  const connection = new Promise<Socket>((resolve, reject) => {
    const socket = createConnection(endpoint.address);
    socket.once("connect", () => {
      socket.destroy();
      resolve(socket);
    });
    socket.once("error", (error) => {
      socket.destroy();
      reject(error);
    });
  });
  await expect(
    withDeadline(connection, 1000, "closed IPC endpoint rejection"),
  ).rejects.toBeDefined();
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
        ["MAIA_CLI_TEST_MODE"]: "1",
        ["MAIA_CLI_TEST_RUNTIME_ROOT"]: node.root,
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
      ["MAIA_CLI_TEST_MODE"]: "1",
      ["MAIA_CLI_TEST_RUNTIME_ROOT"]: node.root,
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

describe("maia-node desktop-local process boundary", () => {
  it("publishes secure discovery and authenticates the exact live node", async () => {
    const node = await startNode();
    const connection = await connectLocalNode({
      profile: "default",
      runtimeRootOverride: node.root,
    });
    expect(connection.descriptor).toMatchObject({
      instanceId: node.ready.instanceId,
      kind: "maia.node.connection",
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
    const descriptor = localNodeConnectionDescriptorSchema.parse(
      JSON.parse(descriptorContent) as unknown,
    );
    const controlEndpoint = controlEndpointForNode(node);
    expect(descriptor).toMatchObject({
      controlEndpoint,
      descriptorVersion: LOCAL_NODE_CONNECTION_DESCRIPTOR_VERSION,
    });
    if (process.platform !== "win32") {
      const descriptorMetadata = await stat(descriptorPath);
      expect(descriptorMetadata.mode & 0o777).toBe(0o600);
      const controlEndpointMetadata = await stat(
        join(node.runtimeDirectory, "control.sock"),
      );
      expect(controlEndpointMetadata.mode & 0o777).toBe(0o600);
    }
    const shutdown = await connection.client.shutdown({
      messageId: "node_discovered_shutdown_01",
    });
    expect(shutdown).toMatchObject({ accepted: true, method: "node.shutdown" });
    expect(await waitForExit(node.child)).toBe(0);
    await expectMissing(descriptorPath);
    await expectEndpointUnavailable(controlEndpoint);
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

  it("shares durable multi-repository project workspaces across the built CLI and SDK", async () => {
    const node = await startNode();
    const primaryRoot = await initializeGitRepository(node.root, "primary");
    const attachedRoot = await initializeGitRepository(node.root, "attached");
    const commandId = "command_integration_project_register";
    const registration = runBuiltCli(node, [
      "project",
      "add",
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
    expect(registered.checkout.ownership).toEqual({
      cleanup: "never",
      kind: "canonical",
    });
    expect(JSON.stringify(registered)).not.toContain(primaryRoot);
    expect(JSON.stringify(registered)).not.toContain(".git");

    const duplicate = runBuiltCli(node, [
      "project",
      "add",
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
        checkout: registered.checkout,
        project: registered.project,
        repository: registered.repository,
        workspace: registered.workspace,
      },
    });

    const attachment = runBuiltCli(node, [
      "workspace",
      "repo",
      "add",
      registered.workspace.id,
      attachedRoot,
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
      checkouts: [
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

  it("recovers a committed mutation after its response is lost and survives restart", async () => {
    const node = await startNode(undefined, { dropMutationResponse: true });
    const repositoryParent = await mkdtemp(
      join(tmpdir(), "maia-unknown-outcome-repository-"),
    );
    runtimeRoots.add(repositoryParent);
    const repositoryRoot = await initializeGitRepository(
      repositoryParent,
      "repository",
    );
    const lost = runBuiltCli(node, [
      "project",
      "add",
      repositoryRoot,
      "--name",
      "Unknown outcome",
      "--json",
    ]);
    expect(lost.code, lost.stderr).toBe(76);
    expect(lost.stdout).toBe("");
    const lostOutput = parseLastJsonLine(lost.stderr);
    if (
      !Predicate.isObject(lostOutput) ||
      !Predicate.isObject(lostOutput.recovery) ||
      typeof lostOutput.recovery.commandId !== "string"
    ) {
      throw new TypeError("The mutation recovery output is invalid.");
    }
    const commandId = lostOutput.recovery.commandId;
    expect(commandId).toMatch(/^command_[a-f0-9]{32}$/u);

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
      "add",
      repositoryRoot,
      "--name",
      "Unknown outcome",
      "--command-id",
      commandId,
      "--json",
    ]);
    expect(replay.code, replay.stderr).toBe(0);
    expect(parseLastJsonLine(replay.stdout)).toMatchObject({
      ok: true,
      result: {
        command: "project.add",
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
          schemaTag: "maia.node-storage/v25",
          schemaVersion: 25,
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
      await expectMissing(node.ready.endpoint.address);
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
      (record) => record.name === "maia.node.ipc.request",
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

  it("rejects bad authentication, malformed and oversized frames, and accepts chunks", async () => {
    const node = await startNode();
    const badAuthentication = encodeFrame(
      authenticatedRequest("B".repeat(LOCAL_NODE_TOKEN_LENGTH), "node.status"),
    );
    const authResponse = await exchange(node.ready.endpoint.address, [
      badAuthentication,
    ]);
    expect(authResponse.payload).toMatchObject({
      error: { code: "authentication_failed" },
      ok: false,
    });
    const malformed = await exchange(node.ready.endpoint.address, [
      encodeFrame({}),
    ]);
    expect(malformed.payload).toMatchObject({
      error: { code: "frame_invalid" },
      ok: false,
    });
    const oversized = Buffer.alloc(LOCAL_NODE_FRAME_HEADER_BYTES);
    oversized.writeUInt32BE(MAX_LOCAL_NODE_FRAME_BYTES + 1);
    const oversizedResponse = await exchange(node.ready.endpoint.address, [
      oversized,
    ]);
    expect(oversizedResponse.payload).toMatchObject({
      error: { code: "frame_too_large" },
      ok: false,
    });
    const statusFrame = encodeFrame(
      authenticatedRequest(node.credential, "node.status"),
    );
    const chunked = [
      statusFrame.subarray(0, 2),
      statusFrame.subarray(2, 9),
      statusFrame.subarray(9),
    ];
    const statusResponse = await exchange(node.ready.endpoint.address, chunked);
    expect(statusResponse.payload).toMatchObject({
      ok: true,
      result: { method: "node.status" },
    });
    const byteChunks = [...statusFrame].map((byte) => Buffer.from([byte]));
    const byteResponse = await exchange(
      node.ready.endpoint.address,
      byteChunks,
    );
    expect(byteResponse.payload).toMatchObject({
      ok: true,
      result: { method: "node.status" },
    });
    await call(node, "node.shutdown");
    expect(await waitForExit(node.child)).toBe(0);
  });

  it("enforces the incomplete-frame deadline without hanging", async () => {
    const node = await startNode();
    const partialFrame = Buffer.from([0, 0, 0, 20, 123]);
    const response = await exchange(node.ready.endpoint.address, [
      partialFrame,
    ]);
    expect(response.payload).toMatchObject({
      error: { code: "frame_invalid" },
      ok: false,
    });
    await call(node, "node.shutdown");
    expect(await waitForExit(node.child)).toBe(0);
  }, 12_000);

  it("keeps discovered control available behind eight partial ordinary connections", async () => {
    const node = await startNode(undefined, {
      connectionCapacityBarrier: true,
      connectionDropBarrier: true,
    });
    const statusFrame = encodeFrame(
      authenticatedRequest(node.credential, "node.status"),
    );
    const held = await Promise.all(
      Array.from({ length: 8 }, () =>
        holdPartialConnection(
          node.ready.endpoint.address,
          statusFrame.subarray(0, 1),
        ),
      ),
    );
    try {
      await waitForFileCreation(
        node.runtimeDirectory,
        "connection-capacity.barrier",
      );
      const excess = attemptExcessConnection(node.ready.endpoint.address);
      try {
        await Promise.all([
          excess.rejected,
          waitForFileCreation(node.runtimeDirectory, "connection-drop.barrier"),
        ]);
      } finally {
        excess.socket.destroy();
      }
      const connection = await connectLocalNode({
        profile: "default",
        runtimeRootOverride: node.root,
      });
      expect(connection.descriptor).toMatchObject({
        controlEndpoint: controlEndpointForNode(node),
      });
      expect(connection.status).toMatchObject({
        instanceId: node.ready.instanceId,
        method: "node.status",
      });

      const released = await Promise.all(
        held.map((socket) =>
          completePartialExchange(socket, statusFrame.subarray(1)),
        ),
      );
      expect(released).toHaveLength(8);
      released.forEach((response) => {
        expect(response.payload).toMatchObject({
          ok: true,
          result: { method: "node.status" },
        });
      });
      await Promise.all(held.map(waitForSocketClose));
      expect(held.every((socket) => socket.destroyed)).toBe(true);

      const shutdown = await connection.client.shutdown({
        messageId: "node_saturated_control_shutdown_01",
      });
      expect(shutdown).toEqual({ accepted: true, method: "node.shutdown" });
      expect(await waitForExit(node.child)).toBe(0);
      await expectEndpointUnavailable(controlEndpointForNode(node));
    } finally {
      held.forEach((socket) => socket.destroy());
    }
    const telemetry = await readFile(node.observabilityPath, "utf8");
    const records = telemetry
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(records).toContainEqual(
      expect.objectContaining({
        metrics: expect.arrayContaining([
          expect.objectContaining({
            id: "maia_node_rejected_requests_total",
            state: expect.objectContaining({
              occurrences: expect.objectContaining({ ["connection_limit"]: 1 }),
            }),
            type: "Frequency",
          }),
        ]),
        recordType: "metric-snapshot",
      }),
    );
  });

  it("forces a stuck connection after the graceful drain deadline", async () => {
    const node = await startNode();
    const held = await holdPartialConnection(node.ready.endpoint.address);
    const startedAt = performance.now();
    const shutdown = await call(node, "node.shutdown");
    expect(shutdown.payload).toMatchObject({ ok: true });
    expect(await waitForExit(node.child)).toBe(0);
    const elapsed = performance.now() - startedAt;
    expect(elapsed).toBeGreaterThanOrEqual(4500);
    expect(elapsed).toBeLessThanOrEqual(PROCESS_DEADLINE_MS);
    await waitForSocketClose(held);
    expect(held.destroyed).toBe(true);
    await expectEndpointUnavailable(controlEndpointForNode(node));
  }, 10_000);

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

  it("recovers stale lock, credential, and endpoint state after a hard crash", async () => {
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
      expect(await waitForExit(child)).toBe(130);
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
      if (process.platform !== "win32") {
        await expect(
          access(join(runtimeDirectory, "node.sock")),
        ).resolves.toBeUndefined();
      }

      child.kill("SIGTERM");
      expect(await waitForExit(child)).toBe(130);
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
    "forces a held socket after SIGTERM and records the actual transition",
    async () => {
      const node = await startNode(undefined, {
        extendedFrameDeadline: true,
      });
      const held = await holdPartialConnection(node.ready.endpoint.address);
      const startedAt = performance.now();
      node.child.kill("SIGTERM");
      expect(await waitForExit(node.child)).toBe(130);
      const elapsed = performance.now() - startedAt;
      expect(elapsed).toBeGreaterThanOrEqual(4500);
      expect(elapsed).toBeLessThanOrEqual(PROCESS_DEADLINE_MS);
      await waitForSocketClose(held);
      expect(held.destroyed).toBe(true);
      await expectMissing(join(node.runtimeDirectory, "auth.token"));
      await expectMissing(join(node.runtimeDirectory, "instance.lock"));
      await expectMissing(node.ready.endpoint.address);
      await expect(access(node.observabilityPath)).resolves.toBeUndefined();
      const telemetry = await readFile(node.observabilityPath, "utf8");
      expect(telemetry).toContain("draining.forced");
    },
    10_000,
  );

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
