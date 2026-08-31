import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

import { resolveCurrentLocalNodeProfileLocation } from "@maiaos/local-ipc";
import {
  integrationApplyPiRpcResultSchema,
  type IntegrationPlanPiRpcResult,
  integrationPlanPiRpcResultSchema,
  integrationRemovePiRpcResultSchema,
  integrationStatusPiRpcResultSchema,
  localNodeReadyRecordSchema,
  runtimeProbeResultSchema,
  sessionEventsListResultSchema,
  sessionListResultSchema,
  sessionShowResultSchema,
} from "@maiaos/protocol";
import { connectLocalNode } from "@maiaos/sdk/node";
import * as Predicate from "effect/Predicate";
import { afterEach, describe, expect, it } from "vitest";

import { resolvePiRpcArtifact } from "./artifact.js";
import { readActivePiRpcAuthorization } from "./authorization/database.js";
import { projectPiRpcAuthorization } from "./authorization/projection.js";
import type { PiRpcAuthorizationProjection } from "./authorization/types.js";
import {
  authorizationMatchesPiRpcArtifact,
  projectPiRpcArtifactAuthorization,
} from "./runtime-probe.js";

const NODE_BIN_PATH = fileURLToPath(
  new URL("../../../dist/bin/maia-node.mjs", import.meta.url),
);
const CLI_BIN_PATH = fileURLToPath(
  new URL("../../../../../apps/cli/dist/bin/maia.mjs", import.meta.url),
);
const PI_ENTRY_PATH =
  "/opt/homebrew/lib/node_modules/@earendil-works/pi-coding-agent/dist/cli.js";
const NODE_24_PATH = "/opt/homebrew/opt/node@24/bin/node";
const PRODUCT_PATH =
  "/opt/homebrew/opt/node@24/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin";
const CLI_REQUEST_DEADLINE_MS = 5000;
const PROCESS_DEADLINE_MS = 8000;
const PI_RPC_RUNNING_WAIT_DEADLINE_MS = 8000;
const MAX_OUTPUT_BYTES = 64 * 1024;

const proofRequested = process.env.MAIA_REAL_PI_RPC_EVIDENCE === "1";

type CliExecution = {
  readonly elapsedMilliseconds: number;
  readonly status: null | number;
  readonly stderr: string;
  readonly stdout: string;
};

type SuccessEnvelope = {
  readonly ok: true;
  readonly result: {
    readonly command: string;
    readonly result: unknown;
  };
};

type PermitRow = {
  readonly ownerKind: string;
  readonly permitId: string;
  readonly processTreeId: null | string;
  readonly runtimeSessionId: string;
  readonly scopeCommandId: string;
  readonly startedAt: null | string;
  readonly state: string;
  readonly terminalReason: null | string;
};

type SessionActivationRow = {
  readonly runtimeSessionId: null | string;
  readonly runtimeThreadId: null | string;
  readonly sessionId: string;
  readonly status: string;
};

type ReadyPiRpcSessionActivation = {
  readonly runtimeSessionId: string;
  readonly runtimeThreadId: string;
  readonly sessionId: string;
};

type CliProjectRegistration = {
  readonly projectId: string;
  readonly workspaceId: string;
};

type CliSessionSummary = {
  readonly revision: string;
  readonly sessionId: string;
  readonly state: string;
};

const roots = new Set<string>();
const children = new Set<ChildProcess>();
const cliTimings: {
  readonly command: string;
  readonly milliseconds: number;
}[] = [];

const withDeadline = async <T>(
  promise: Promise<T>,
  label: string,
  milliseconds = PROCESS_DEADLINE_MS,
): Promise<T> => {
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<never>((_resolve, reject) => {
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

const waitForExit = (child: ChildProcess): Promise<null | number> =>
  child.exitCode === null
    ? new Promise((resolve) => {
        child.once("exit", resolve);
      })
    : Promise.resolve(child.exitCode);

const stopChild = async (child: ChildProcess): Promise<void> => {
  if (child.exitCode === null && child.signalCode === null) {
    child.kill("SIGTERM");
    try {
      await withDeadline(waitForExit(child), "child cleanup");
    } catch {
      child.kill("SIGKILL");
      await withDeadline(waitForExit(child), "child force cleanup");
    }
  }
  children.delete(child);
};

afterEach(async () => {
  await Promise.all([...children].map(stopChild));
  await Promise.all(
    [...roots].map((root) => rm(root, { force: true, recursive: true })),
  );
  children.clear();
  roots.clear();
});

const removeOverflowCharacter = (
  value: string,
  maximumBytes: number,
): string =>
  Buffer.byteLength(value, "utf8") <= maximumBytes
    ? value
    : removeOverflowCharacter(value.slice(0, -1), maximumBytes);

const truncateUtf8 = (value: string, maximumBytes: number): string => {
  const bytes = Buffer.from(value, "utf8");
  if (bytes.byteLength <= maximumBytes) return value;
  return removeOverflowCharacter(
    bytes.subarray(0, maximumBytes).toString("utf8"),
    maximumBytes,
  );
};

const collectOutput = (child: ChildProcess, onOverflow?: () => void) => {
  let stderr = "";
  let stdout = "";
  let totalBytes = 0;
  let overflowed = false;
  const append = (current: string, chunk: Buffer): string => {
    const chunkText = chunk.toString("utf8");
    const remainingBytes = Math.max(0, MAX_OUTPUT_BYTES - totalBytes);
    if (
      chunk.byteLength > remainingBytes ||
      Buffer.byteLength(chunkText, "utf8") > remainingBytes
    ) {
      overflowed = true;
      onOverflow?.();
    }
    const retained = truncateUtf8(chunkText, remainingBytes);
    totalBytes += Buffer.byteLength(retained, "utf8");
    return current + retained;
  };
  child.stderr?.on("data", (chunk: Buffer) => {
    stderr = append(stderr, chunk);
  });
  child.stdout?.on("data", (chunk: Buffer) => {
    stdout = append(stdout, chunk);
  });
  return {
    overflowed: () => overflowed,
    stderr: () => stderr,
    stdout: () => stdout,
  };
};

const waitForReadiness = (
  child: ChildProcess,
  output: ReturnType<typeof collectOutput>,
): Promise<void> =>
  withDeadline(
    new Promise((resolve, reject) => {
      const inspect = (): void => {
        const newline = output.stdout().indexOf("\n");
        if (newline < 0) return;
        try {
          localNodeReadyRecordSchema.parse(
            JSON.parse(output.stdout().slice(0, newline)) as unknown,
          );
          resolve();
        } catch (error: unknown) {
          reject(
            error instanceof Error
              ? error
              : new Error("The node readiness record is invalid."),
          );
        }
      };
      child.stdout?.on("data", inspect);
      child.once("exit", (code) => {
        reject(
          new Error(
            `maia-node exited ${String(code)} before readiness: ${output.stderr()}`,
          ),
        );
      });
      inspect();
    }),
    "node readiness",
  );

const startNode = async (root: string): Promise<ChildProcess> => {
  const child = spawn(
    process.execPath,
    [NODE_BIN_PATH, "--desktop", "--json"],
    {
      env: {
        ...process.env,
        ["MAIA_NODE_TEST_INTEGRATION_AUTHORIZATION"]: "1",
        ["MAIA_NODE_TEST_MODE"]: "1",
        ["MAIA_NODE_TEST_RUNTIME_ROOT"]: root,
        ["PATH"]: PRODUCT_PATH,
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  children.add(child);
  await waitForReadiness(child, collectOutput(child));
  return child;
};

const runCli = (root: string, arguments_: readonly string[]): CliExecution => {
  const startedAt = performance.now();
  const result = spawnSync(process.execPath, [CLI_BIN_PATH, ...arguments_], {
    encoding: "utf8",
    env: {
      ...process.env,
      ["MAIA_CLI_TEST_MODE"]: "1",
      ["MAIA_CLI_TEST_RUNTIME_ROOT"]: root,
      ["PATH"]: PRODUCT_PATH,
    },
    maxBuffer: MAX_OUTPUT_BYTES,
    timeout: PROCESS_DEADLINE_MS,
  });
  const execution = {
    elapsedMilliseconds: performance.now() - startedAt,
    status: result.status,
    stderr: result.stderr,
    stdout: result.stdout,
  };
  expect(result.error).toBeUndefined();
  expect(result.signal).toBeNull();
  expect(execution.elapsedMilliseconds).toBeLessThanOrEqual(
    CLI_REQUEST_DEADLINE_MS,
  );
  expect(
    Buffer.byteLength(`${execution.stdout}${execution.stderr}`, "utf8"),
  ).toBeLessThanOrEqual(MAX_OUTPUT_BYTES);
  cliTimings.push({
    command: `${arguments_[0] ?? "unknown"}.${arguments_[1] ?? "unknown"}`,
    milliseconds: Math.ceil(execution.elapsedMilliseconds),
  });
  return execution;
};

const runCliAsync = async (
  root: string,
  arguments_: readonly string[],
  deadlineMilliseconds = CLI_REQUEST_DEADLINE_MS,
): Promise<CliExecution> => {
  const startedAt = performance.now();
  const child = spawn(process.execPath, [CLI_BIN_PATH, ...arguments_], {
    env: {
      ...process.env,
      ["MAIA_CLI_TEST_MODE"]: "1",
      ["MAIA_CLI_TEST_RUNTIME_ROOT"]: root,
      ["PATH"]: PRODUCT_PATH,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  children.add(child);
  const output = collectOutput(child, () => {
    if (child.exitCode === null && child.signalCode === null)
      child.kill("SIGTERM");
  });
  try {
    const status = await withDeadline(
      new Promise<null | number>((resolve, reject) => {
        child.once("error", reject);
        child.once("close", (code, signal) => {
          if (signal !== null) {
            reject(new Error(`maia CLI exited by ${signal}.`));
            return;
          }
          resolve(code);
        });
      }),
      `maia CLI ${arguments_.slice(0, 2).join(".")}`,
      deadlineMilliseconds,
    );
    if (output.overflowed()) {
      throw new Error(
        `maia CLI ${arguments_.slice(0, 2).join(".")} exceeded its ${String(MAX_OUTPUT_BYTES)}-byte output bound.`,
      );
    }
    const execution = {
      elapsedMilliseconds: performance.now() - startedAt,
      status,
      stderr: output.stderr(),
      stdout: output.stdout(),
    };
    expect(execution.elapsedMilliseconds).toBeLessThanOrEqual(
      deadlineMilliseconds,
    );
    expect(
      Buffer.byteLength(`${execution.stdout}${execution.stderr}`, "utf8"),
    ).toBeLessThanOrEqual(MAX_OUTPUT_BYTES);
    cliTimings.push({
      command: `${arguments_[0] ?? "unknown"}.${arguments_[1] ?? "unknown"}`,
      milliseconds: Math.ceil(execution.elapsedMilliseconds),
    });
    return execution;
  } catch (error) {
    await stopChild(child);
    if (output.overflowed()) {
      throw new Error(
        `maia CLI ${arguments_.slice(0, 2).join(".")} exceeded its ${String(MAX_OUTPUT_BYTES)}-byte output bound during execution.`,
        { cause: error },
      );
    }
    throw error;
  } finally {
    children.delete(child);
  }
};

const expectSuccess = <T>(
  execution: CliExecution,
  parse: (value: unknown) => T,
  expectedStatus = 0,
): T => {
  expect(execution.status, `${execution.stderr}${execution.stdout}`).toBe(
    expectedStatus,
  );
  expect(execution.stderr).toBe("");
  const envelope = JSON.parse(execution.stdout) as SuccessEnvelope;
  expect(envelope.ok).toBe(true);
  return parse(envelope.result.result);
};

const runtimeDirectoryFor = (root: string): string =>
  resolveCurrentLocalNodeProfileLocation({
    profile: "default",
    runtimeRootOverride: root,
  }).runtimeDirectory;

const shutdownNode = async (
  root: string,
  child: ChildProcess,
  messageId: string,
): Promise<void> => {
  const connection = await connectLocalNode({ runtimeRootOverride: root });
  await connection.client.shutdown({ messageId });
  expect(await withDeadline(waitForExit(child), "node shutdown")).toBe(0);
  children.delete(child);
};

type PiRpcProcess = {
  readonly command: string;
  readonly pid: number;
  readonly processTitle: "pi";
};

const parsePiRpcProcess = (line: string): PiRpcProcess | undefined => {
  const match = /^\s*(\d+)\s+(.+)$/u.exec(line);
  if (match === null) return;
  const pid = Number.parseInt(match[1] ?? "", 10);
  const command = match[2] ?? "";
  if (!Number.isSafeInteger(pid) || pid <= 0 || command.trim() !== "pi") {
    return;
  }
  return { command, pid, processTitle: "pi" };
};

const samplePiRpcProcesses = (): ReadonlyMap<number, PiRpcProcess> => {
  const sample = spawnSync("/bin/ps", ["-axo", "pid=,command="], {
    encoding: "utf8",
    maxBuffer: 1024 * 1024,
    timeout: PROCESS_DEADLINE_MS,
  });
  expect(sample.status, sample.stderr).toBe(0);
  return new Map(
    sample.stdout
      .split("\n")
      .map(parsePiRpcProcess)
      .filter((process_): process_ is PiRpcProcess => process_ !== undefined)
      .map((process_) => [process_.pid, process_] as const),
  );
};

const piRpcProcessIds = (): ReadonlySet<number> =>
  new Set(samplePiRpcProcesses().keys());

const waitForPiRpcSessionProcesses = async (
  baselineProcessIds: ReadonlySet<number>,
): Promise<ReadonlyMap<number, PiRpcProcess>> => {
  const deadline = performance.now() + PI_RPC_RUNNING_WAIT_DEADLINE_MS;
  const poll = async (): Promise<ReadonlyMap<number, PiRpcProcess>> => {
    const processes = samplePiRpcProcesses();
    const newProcesses = new Map(
      [...processes].filter(([pid]) => !baselineProcessIds.has(pid)),
    );
    if (newProcesses.size === 2) return newProcesses;
    if (performance.now() >= deadline) {
      throw new Error(
        `Expected exactly two new Pi-titled Session processes before the bounded deadline: ${JSON.stringify([...processes.values()])}`,
      );
    }
    await new Promise<void>((resolve) => setTimeout(resolve, 50));
    return poll();
  };
  return poll();
};

const waitForPiRpcProcessesToReturnToBaseline = async (
  baselineProcessIds: ReadonlySet<number>,
): Promise<void> => {
  const deadline = performance.now() + PI_RPC_RUNNING_WAIT_DEADLINE_MS;
  const poll = async (): Promise<void> => {
    const processes = samplePiRpcProcesses();
    if ([...processes.keys()].every((pid) => baselineProcessIds.has(pid))) {
      return;
    }
    if (performance.now() >= deadline) {
      throw new Error(
        `Pi RPC process set did not return to baseline: ${JSON.stringify([...processes.values()])}`,
      );
    }
    await new Promise<void>((resolve) => setTimeout(resolve, 50));
    return poll();
  };
  return poll();
};

const readPermits = (runtimeDirectory: string): readonly PermitRow[] => {
  const database = new DatabaseSync(join(runtimeDirectory, "maia.sqlite"), {
    readOnly: true,
  });
  try {
    return database
      .prepare(
        `SELECT permit_id AS permitId, owner_kind AS ownerKind,
           process_tree_id AS processTreeId,
           runtime_session_id AS runtimeSessionId,
           scope_command_id AS scopeCommandId, started_at AS startedAt, state,
           terminal_reason AS terminalReason
         FROM pi_rpc_authorization_permits ORDER BY sequence`,
      )
      .all() as unknown as readonly PermitRow[];
  } finally {
    database.close();
  }
};

const readSessionActivations = (
  runtimeDirectory: string,
  sessionIds: readonly [string, string],
): readonly SessionActivationRow[] => {
  const database = new DatabaseSync(join(runtimeDirectory, "maia.sqlite"), {
    readOnly: true,
  });
  try {
    return database
      .prepare(
        `SELECT session_id AS sessionId, runtime_session_id AS runtimeSessionId,
           runtime_thread_id AS runtimeThreadId, status
         FROM session_runtime_activations
         WHERE session_id IN (?, ?) ORDER BY session_id`,
      )
      .all(...sessionIds) as unknown as readonly SessionActivationRow[];
  } finally {
    database.close();
  }
};

const readSessionTurnCount = (runtimeDirectory: string): number => {
  const database = new DatabaseSync(join(runtimeDirectory, "maia.sqlite"), {
    readOnly: true,
  });
  try {
    return (
      database.prepare(`SELECT count(*) AS value FROM session_turns`).get() as {
        readonly value: number;
      }
    ).value;
  } finally {
    database.close();
  }
};

const initializeGitRepository = async (root: string): Promise<string> => {
  const repository = join(root, "repository");
  await mkdir(repository, { mode: 0o700 });
  const runGit = (arguments_: readonly string[]): void => {
    const result = spawnSync(
      "/usr/bin/git",
      ["-C", repository, ...arguments_],
      {
        encoding: "utf8",
        env: {
          ["GIT_CONFIG_GLOBAL"]: "/dev/null",
          ["GIT_CONFIG_NOSYSTEM"]: "1",
          ["LANG"]: "C",
          ["PATH"]: "/usr/bin:/bin:/usr/sbin:/sbin",
        },
        maxBuffer: MAX_OUTPUT_BYTES,
        timeout: PROCESS_DEADLINE_MS,
      },
    );
    expect(result.error).toBeUndefined();
    expect(result.signal).toBeNull();
    expect(result.status, result.stderr).toBe(0);
  };
  runGit(["init", "--quiet"]);
  runGit(["config", "user.email", "maia@example.invalid"]);
  runGit(["config", "user.name", "Maia Integration"]);
  await writeFile(join(repository, "README.md"), "# Maia\n", "utf8");
  runGit(["add", "README.md"]);
  runGit(["commit", "--quiet", "--message", "initial"]);
  return realpath(repository);
};

const MAX_SESSION_FILE_BYTES = 16 * 1024 * 1024;
const MAX_SESSION_RECORDS = 1024;

type PiRpcSessionRecord = Readonly<Record<string, unknown>>;

const readBoundedSessionRecords = async (
  sessionFile: string,
): Promise<readonly PiRpcSessionRecord[]> => {
  const bytes = await readFile(sessionFile);
  if (bytes.byteLength > MAX_SESSION_FILE_BYTES) {
    throw new Error("The persisted Pi Session file exceeded its proof bound.");
  }
  const lines = bytes.toString("utf8").trimEnd().split("\n");
  if (lines.length > MAX_SESSION_RECORDS) {
    throw new Error(
      "The persisted Pi Session record count exceeded its proof bound.",
    );
  }
  return lines.map((line) => {
    const record: unknown = JSON.parse(line);
    if (!Predicate.isObject(record)) {
      throw new TypeError("The persisted Pi Session record is not an object.");
    }
    return record;
  });
};

const assertNoModelSessionFile = async (sessionFile: string): Promise<void> => {
  const records = await readBoundedSessionRecords(sessionFile);
  expect(records.filter((record) => record.type === "session")).toHaveLength(1);
  expect(records.filter((record) => record.type === "message")).toHaveLength(0);
};

const expectProjectRegistration = (value: unknown): CliProjectRegistration => {
  if (
    !Predicate.isObject(value) ||
    typeof value.projectId !== "string" ||
    typeof value.workspaceId !== "string"
  ) {
    throw new TypeError("The CLI project registration result is invalid.");
  }
  return { projectId: value.projectId, workspaceId: value.workspaceId };
};

const expectSessionCreation = (value: unknown): CliSessionSummary => {
  if (
    !Predicate.isObject(value) ||
    typeof value.sessionId !== "string" ||
    typeof value.state !== "string"
  ) {
    throw new TypeError("The CLI Session creation result is invalid.");
  }
  return { revision: "0", sessionId: value.sessionId, state: value.state };
};

const expectSessionSummary = (value: unknown): CliSessionSummary => {
  if (
    !Predicate.isObject(value) ||
    typeof value.revision !== "string" ||
    typeof value.sessionId !== "string" ||
    typeof value.state !== "string"
  ) {
    throw new TypeError("The CLI Session result is invalid.");
  }
  return {
    revision: value.revision,
    sessionId: value.sessionId,
    state: value.state,
  };
};

const requireReadyPiRpcSessionActivations = (
  rows: readonly SessionActivationRow[],
  sessionIds: readonly [string, string],
): readonly [ReadyPiRpcSessionActivation, ReadyPiRpcSessionActivation] => {
  if (
    rows.length !== 2 ||
    rows.some(
      (row) =>
        row.status !== "ready" ||
        typeof row.runtimeSessionId !== "string" ||
        typeof row.runtimeThreadId !== "string",
    ) ||
    new Set(rows.map((row) => row.sessionId)).size !== 2 ||
    !sessionIds.every((sessionId) =>
      rows.some((row) => row.sessionId === sessionId),
    )
  ) {
    throw new TypeError(
      "The persisted Pi RPC Session activations are invalid.",
    );
  }
  return rows as unknown as readonly [
    ReadyPiRpcSessionActivation,
    ReadyPiRpcSessionActivation,
  ];
};

const waitForRunningPiSessions = async (
  root: string,
  sessionIds: readonly [string, string],
): Promise<void> => {
  const deadline = performance.now() + PI_RPC_RUNNING_WAIT_DEADLINE_MS;
  const poll = async (lastSessions?: unknown): Promise<void> => {
    const remaining = deadline - performance.now();
    if (remaining <= 0) {
      throw new Error(
        `Pi RPC Sessions did not both reach running before the bounded deadline: ${JSON.stringify(lastSessions)}`,
      );
    }
    const results = await Promise.all(
      sessionIds.map((sessionId) =>
        runCliAsync(
          root,
          ["session", "show", sessionId, "--json"],
          Math.max(1, Math.min(CLI_REQUEST_DEADLINE_MS, remaining)),
        ),
      ),
    );
    const sessions = results.map(
      (result) => expectSuccess(result, sessionShowResultSchema.parse).session,
    );
    if (sessions.every((session) => session.state === "running")) return;
    const waitMilliseconds = Math.min(50, deadline - performance.now());
    if (waitMilliseconds > 0) {
      await new Promise<void>((resolve) =>
        setTimeout(resolve, waitMilliseconds),
      );
    }
    return poll(sessions);
  };
  return poll();
};

const waitForPiRpcSessionPermitSettlement = async (
  runtimeDirectory: string,
  permitIds: ReadonlySet<string>,
  deadline = performance.now() + PI_RPC_RUNNING_WAIT_DEADLINE_MS,
): Promise<readonly PermitRow[]> => {
  const permits = readPermits(runtimeDirectory).filter((permit) =>
    permitIds.has(permit.permitId),
  );
  if (
    permits.length === permitIds.size &&
    permits.every((permit) => permit.state === "terminal")
  ) {
    return permits;
  }
  const waitMilliseconds = Math.min(50, deadline - performance.now());
  if (waitMilliseconds <= 0) {
    throw new Error(
      `Pi RPC Session permits did not settle before the bounded deadline: ${JSON.stringify(permits)}`,
    );
  }
  await new Promise<void>((resolve) => setTimeout(resolve, waitMilliseconds));
  return waitForPiRpcSessionPermitSettlement(
    runtimeDirectory,
    permitIds,
    deadline,
  );
};

const assertPiRpcPrivateRuntimeRetainsOnlySessions = async (
  runtimeDirectory: string,
  runtimeSessionIds: ReadonlySet<string>,
): Promise<void> => {
  const path = join(runtimeDirectory, "harness", "pi-rpc");
  const entries = await readdir(path);
  expect(entries.toSorted()).toEqual([...runtimeSessionIds].toSorted());
};

const readActiveAuthorization = (
  runtimeDirectory: string,
): PiRpcAuthorizationProjection => {
  const database = new DatabaseSync(join(runtimeDirectory, "maia.sqlite"), {
    readOnly: true,
  });
  try {
    const row = readActivePiRpcAuthorization(database);
    if (row === undefined) {
      throw new Error("The active Pi RPC authorization is missing.");
    }
    return projectPiRpcAuthorization(database, row);
  } finally {
    database.close();
  }
};

const assertRequestPrivateCleanup = async (
  runtimeDirectory: string,
): Promise<void> => {
  const path = join(runtimeDirectory, "harness", "pi-rpc");
  const entries = await readdir(path).catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error instanceof Error
      ? error
      : new Error("The Pi RPC private runtime directory could not be read.");
  });
  expect(entries).toEqual([]);
};

describe("built real Pi RPC no-model product boundary", () => {
  it.runIf(proofRequested)(
    "runs two independent no-model Sessions through restart and revocation without survivors",
    async () => {
      expect({
        architecture: process.arch,
        node: process.versions.node,
        platform: process.platform,
      }).toEqual({
        architecture: "arm64",
        node: "24.19.0",
        platform: "darwin",
      });
      expect(
        [PI_ENTRY_PATH, NODE_24_PATH, NODE_BIN_PATH, CLI_BIN_PATH].every(
          existsSync,
        ),
      ).toBe(true);
      expect(await realpath(NODE_24_PATH)).toBe(process.execPath);
      const root = await realpath(await mkdtemp(join(tmpdir(), "m-p-")));
      roots.add(root);
      const baselineProcessIds = piRpcProcessIds();
      let node = await startNode(root);

      const initialStatus = expectSuccess(
        runCli(root, ["integration", "status", "pi-rpc", "--json"]),
        integrationStatusPiRpcResultSchema.parse,
      );
      expect(initialStatus.items).toEqual([
        {
          authorizationAvailable: false,
          nextAction: "plan_and_apply",
          reason: "no_authorization",
        },
      ]);
      const deniedProbe = expectSuccess(
        runCli(root, ["runtime", "probe", "pi-rpc", "--json"]),
        runtimeProbeResultSchema.parse,
        69,
      );
      expect(deniedProbe).toMatchObject({
        adapter: "pi-rpc",
        authority: {
          modelTurn: false,
          prompt: false,
          session: false,
          tools: false,
          workspace: false,
        },
        reason: "integration_not_authorized",
        status: "unavailable",
      });
      expect(piRpcProcessIds()).toEqual(baselineProcessIds);

      const planned: IntegrationPlanPiRpcResult = expectSuccess(
        runCli(root, ["integration", "plan", "pi-rpc", "--json"]),
        integrationPlanPiRpcResultSchema.parse,
      );
      expect(planned.plan.target).toMatchObject({
        adapter: "pi-rpc",
        entry: { path: PI_ENTRY_PATH },
        interpreter: { version: "24.19.0" },
        ownerKinds: ["pi-rpc-probe", "pi-rpc-session"],
      });
      const applied = expectSuccess(
        runCli(root, [
          "integration",
          "apply",
          planned.plan.planId,
          "--integration",
          "pi-rpc",
          "--command-id",
          "pi_rpc_product_apply_01",
          "--json",
        ]),
        integrationApplyPiRpcResultSchema.parse,
      );
      expect(applied).toMatchObject({
        authorization: {
          ownerKinds: ["pi-rpc-probe", "pi-rpc-session"],
          state: "active",
        },
        outcome: "applied",
      });
      expect(applied.authorization.ownerKinds).toEqual(
        planned.plan.target.ownerKinds,
      );
      await shutdownNode(root, node, "pi_rpc_product_shutdown_before_restart");

      node = await startNode(root);
      const restartedStatus = expectSuccess(
        runCli(root, ["integration", "status", "pi-rpc", "--json"]),
        integrationStatusPiRpcResultSchema.parse,
      );
      expect(restartedStatus.items).toEqual([
        expect.objectContaining({
          activeUnsettledPermits: 0,
          authorization: expect.objectContaining({ state: "active" }),
          authorizationAvailable: true,
          nextAction: "none",
          revokingUnsettledPermits: 0,
        }),
      ]);

      const runtimeDirectory = runtimeDirectoryFor(root);
      const persistedAuthorization = readActiveAuthorization(runtimeDirectory);
      const persistedArtifact = persistedAuthorization.artifact;
      const currentArtifact = projectPiRpcArtifactAuthorization(
        resolvePiRpcArtifact({
          interpreterPath: persistedArtifact.interpreterPath,
          piExecutablePath: PI_ENTRY_PATH,
        }),
      );
      expect(currentArtifact).toEqual(persistedArtifact);
      expect(
        authorizationMatchesPiRpcArtifact(
          persistedAuthorization,
          resolvePiRpcArtifact({
            interpreterPath: persistedArtifact.interpreterPath,
            piExecutablePath: "/opt/homebrew/bin/pi",
          }),
        ),
      ).toBe(true);
      const probeExecution = runCli(root, [
        "runtime",
        "probe",
        "pi-rpc",
        "--json",
      ]);
      const probeEnvelope = JSON.parse(
        probeExecution.stdout,
      ) as SuccessEnvelope;
      const probe = runtimeProbeResultSchema.parse(probeEnvelope.result.result);
      const probeTelemetry = await readFile(
        join(runtimeDirectory, "events.ndjson"),
        "utf8",
      );
      expect(
        probeExecution.status,
        JSON.stringify({
          permits: readPermits(runtimeDirectory),
          probe,
          telemetry: probeTelemetry.trim().split("\n").slice(-12),
        }),
      ).toBe(0);
      expect(probeExecution.stderr).toBe("");
      expect(probe).toMatchObject({
        adapter: "pi-rpc",
        authority: {
          modelTurn: false,
          ownerKind: "pi-rpc-probe",
          prompt: false,
          scope: "request",
          session: false,
          tools: false,
          workspace: false,
        },
        automaticCompactionEnabled: false,
        automaticRetryEnabled: false,
        operations: ["set_auto_retry", "set_auto_compaction", "get_state"],
        releaseQualified: false,
        runtime: "pi",
        status: "ready",
        transport: "stdio-jsonl",
      });
      expect(probe).not.toHaveProperty("prompt");
      expect(probe).not.toHaveProperty("sessionId");
      expect(probe).not.toHaveProperty("workspaceId");

      expect(readPermits(runtimeDirectory)).toEqual([
        expect.objectContaining({
          ownerKind: "pi-rpc-probe",
          processTreeId: expect.any(String),
          startedAt: expect.any(String),
          state: "terminal",
          terminalReason: "completed",
        }),
      ]);
      await assertRequestPrivateCleanup(runtimeDirectory);
      const statusAfterProbe = expectSuccess(
        runCli(root, ["integration", "status", "pi-rpc", "--json"]),
        integrationStatusPiRpcResultSchema.parse,
      );
      expect(statusAfterProbe.items[0]).toMatchObject({
        activeUnsettledPermits: 0,
        authorization: { state: "active" },
        revokingUnsettledPermits: 0,
      });

      const repository = await initializeGitRepository(root);
      const registration = expectProjectRegistration(
        expectSuccess(
          runCli(root, [
            "project",
            "add",
            repository,
            "--command-id",
            "pi_rpc_product_project_add_01",
            "--json",
          ]),
          (value) => value,
        ),
      );
      const firstCreated = expectSessionCreation(
        expectSuccess(
          runCli(root, [
            "session",
            "create",
            registration.workspaceId,
            "--runtime",
            "pi",
            "--profile",
            "pi-rpc",
            "--command-id",
            "pi_rpc_product_session_create_01",
            "--json",
          ]),
          (value) => value,
        ),
      );
      const secondCreated = expectSessionCreation(
        expectSuccess(
          runCli(root, [
            "session",
            "create",
            registration.workspaceId,
            "--runtime",
            "pi",
            "--profile",
            "pi-rpc",
            "--command-id",
            "pi_rpc_product_session_create_02",
            "--json",
          ]),
          (value) => value,
        ),
      );
      expect(firstCreated).toMatchObject({ state: "idle" });
      expect(secondCreated).toMatchObject({ state: "idle" });
      expect(firstCreated.sessionId).not.toBe(secondCreated.sessionId);
      const sessionIds: readonly [string, string] = [
        firstCreated.sessionId,
        secondCreated.sessionId,
      ];

      const starts = await Promise.all(
        sessionIds.map((sessionId, index) =>
          runCliAsync(root, [
            "session",
            "start",
            sessionId,
            "--expected-revision",
            "1",
            "--command-id",
            `pi_rpc_product_session_start_0${String(index + 1)}`,
            "--json",
          ]),
        ),
      );
      starts
        .map((start) =>
          expectSessionSummary(expectSuccess(start, (value) => value)),
        )
        .forEach((start) => {
          expect(start).toMatchObject({ state: "starting" });
          expect(sessionIds).toContain(start.sessionId);
        });
      await waitForRunningPiSessions(root, sessionIds);

      const beforeRestart = requireReadyPiRpcSessionActivations(
        readSessionActivations(runtimeDirectory, sessionIds),
        sessionIds,
      );
      const beforeRestartRuntimeSessionIds = new Set(
        beforeRestart.map((activation) => activation.runtimeSessionId),
      );
      expect(beforeRestartRuntimeSessionIds.size).toBe(2);
      expect(
        new Set(beforeRestart.map((activation) => activation.runtimeThreadId))
          .size,
      ).toBe(2);
      const beforeRestartPiProcesses =
        await waitForPiRpcSessionProcesses(baselineProcessIds);
      await Promise.all(
        beforeRestart.map(async (activation) => {
          expect(await realpath(activation.runtimeThreadId)).toBe(
            activation.runtimeThreadId,
          );
          await assertNoModelSessionFile(activation.runtimeThreadId);
        }),
      );
      expect(readSessionTurnCount(runtimeDirectory)).toBe(0);
      const activeSessionPermits = readPermits(runtimeDirectory).filter(
        (permit) => permit.ownerKind === "pi-rpc-session",
      );
      expect(activeSessionPermits).toHaveLength(2);
      expect(
        activeSessionPermits.every(
          (permit) =>
            permit.state === "started" &&
            typeof permit.processTreeId === "string" &&
            typeof permit.startedAt === "string",
        ),
      ).toBe(true);
      expect(
        new Set(activeSessionPermits.map((permit) => permit.permitId)).size,
      ).toBe(2);
      expect(
        new Set(activeSessionPermits.map((permit) => permit.processTreeId))
          .size,
      ).toBe(2);
      expect(
        new Set(activeSessionPermits.map((permit) => permit.runtimeSessionId)),
      ).toEqual(beforeRestartRuntimeSessionIds);
      expect(
        new Set(activeSessionPermits.map((permit) => permit.scopeCommandId)),
      ).toEqual(
        new Set([
          "pi_rpc_product_session_start_01",
          "pi_rpc_product_session_start_02",
        ]),
      );
      const originalSessionPermits = activeSessionPermits.map((permit) => ({
        permitId: permit.permitId,
        processTreeId: permit.processTreeId,
        runtimeSessionId: permit.runtimeSessionId,
      }));

      await shutdownNode(root, node, "pi_rpc_product_shutdown_session_restart");
      const settledOriginalPermits = await waitForPiRpcSessionPermitSettlement(
        runtimeDirectory,
        new Set(originalSessionPermits.map(({ permitId }) => permitId)),
      );
      originalSessionPermits.forEach(({ permitId, processTreeId }) => {
        expect(settledOriginalPermits).toContainEqual(
          expect.objectContaining({
            permitId,
            processTreeId,
            state: "terminal",
            terminalReason: "completed",
          }),
        );
      });
      await waitForPiRpcProcessesToReturnToBaseline(baselineProcessIds);
      node = await startNode(root);
      await waitForRunningPiSessions(root, sessionIds);
      const afterRestart = requireReadyPiRpcSessionActivations(
        readSessionActivations(runtimeDirectory, sessionIds),
        sessionIds,
      );
      expect(
        new Set(afterRestart.map((activation) => activation.runtimeSessionId)),
      ).toEqual(beforeRestartRuntimeSessionIds);
      expect(
        new Set(afterRestart.map((activation) => activation.runtimeThreadId)),
      ).toEqual(
        new Set(beforeRestart.map((activation) => activation.runtimeThreadId)),
      );
      const afterRestartPiProcesses =
        await waitForPiRpcSessionProcesses(baselineProcessIds);
      expect(
        [...beforeRestartPiProcesses.keys()].some((pid) =>
          afterRestartPiProcesses.has(pid),
        ),
      ).toBe(false);
      await Promise.all(
        afterRestart.map(async (activation) => {
          expect(await realpath(activation.runtimeThreadId)).toBe(
            activation.runtimeThreadId,
          );
          await assertNoModelSessionFile(activation.runtimeThreadId);
        }),
      );
      expect(readSessionTurnCount(runtimeDirectory)).toBe(0);
      const afterRestartStartedPermits = readPermits(runtimeDirectory).filter(
        (permit) =>
          permit.ownerKind === "pi-rpc-session" && permit.state === "started",
      );
      expect(afterRestartStartedPermits).toHaveLength(2);
      expect(
        new Set(afterRestartStartedPermits.map((permit) => permit.permitId))
          .size,
      ).toBe(2);
      expect(
        new Set(
          afterRestartStartedPermits.map((permit) => permit.processTreeId),
        ).size,
      ).toBe(2);
      expect(
        new Set(
          afterRestartStartedPermits.map((permit) => permit.runtimeSessionId),
        ),
      ).toEqual(beforeRestartRuntimeSessionIds);
      expect(
        afterRestartStartedPermits.every(
          (permit) =>
            permit.processTreeId !== null &&
            !originalSessionPermits.some(
              (original) =>
                original.permitId === permit.permitId ||
                original.processTreeId === permit.processTreeId,
            ),
        ),
      ).toBe(true);

      const sessions = expectSuccess(
        runCli(root, [
          "session",
          "list",
          "--project",
          registration.projectId,
          "--json",
        ]),
        sessionListResultSchema.parse,
      );
      expect(
        sessions.items
          .filter((session) => sessionIds.includes(session.id))
          .map((session) => ({
            id: session.id,
            profile: session.runtime === "pi" ? session.profile : undefined,
            runtime: session.runtime,
            state: session.state,
          })),
      ).toEqual(
        expect.arrayContaining([
          {
            id: firstCreated.sessionId,
            profile: "pi-rpc",
            runtime: "pi",
            state: "running",
          },
          {
            id: secondCreated.sessionId,
            profile: "pi-rpc",
            runtime: "pi",
            state: "running",
          },
        ]),
      );
      sessionIds.map((sessionId) => {
        const shown = expectSuccess(
          runCli(root, ["session", "show", sessionId, "--json"]),
          sessionShowResultSchema.parse,
        );
        expect(shown.session).toMatchObject({
          id: sessionId,
          profile: "pi-rpc",
          runtime: "pi",
          state: "running",
        });
        const events = expectSuccess(
          runCli(root, [
            "session",
            "events",
            sessionId,
            "--limit",
            "32",
            "--json",
          ]),
          sessionEventsListResultSchema.parse,
        );
        const eventCounts = events.items.reduce<Record<string, number>>(
          (counts, event) => ({
            ...counts,
            [event.eventType]: (counts[event.eventType] ?? 0) + 1,
          }),
          {},
        );
        expect(Object.entries(eventCounts).toSorted()).toEqual([
          ["session.created", 1],
          ["session.runtime.recovery.requested", 1],
          ["session.runtime.resumed", 1],
          ["session.runtime.started", 1],
          ["session.start.requested", 1],
        ]);
      });
      const resumedSessionPermits = readPermits(runtimeDirectory).filter(
        (permit) =>
          permit.ownerKind === "pi-rpc-session" && permit.state === "started",
      );
      expect(resumedSessionPermits).toHaveLength(2);
      expect(
        new Set(resumedSessionPermits.map((permit) => permit.runtimeSessionId)),
      ).toEqual(beforeRestartRuntimeSessionIds);
      const revokedPermitIds = new Set(
        resumedSessionPermits.map((permit) => permit.permitId),
      );

      const removed = expectSuccess(
        runCli(root, [
          "integration",
          "remove",
          "pi-rpc",
          "--command-id",
          "pi_rpc_product_remove_01",
          "--json",
        ]),
        integrationRemovePiRpcResultSchema.parse,
      );
      expect(removed).toMatchObject({
        authorization: { state: "revoked" },
        outcome: "revoked",
        remainingUnsettledPermits: 0,
      });
      const settledPermits = await waitForPiRpcSessionPermitSettlement(
        runtimeDirectory,
        revokedPermitIds,
      );
      expect(settledPermits).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            ownerKind: "pi-rpc-session",
            state: "terminal",
            terminalReason: "revoked_after_start",
          }),
        ]),
      );
      expect(
        settledPermits.every(
          (permit) => permit.terminalReason === "revoked_after_start",
        ),
      ).toBe(true);
      await waitForPiRpcProcessesToReturnToBaseline(baselineProcessIds);
      await assertPiRpcPrivateRuntimeRetainsOnlySessions(
        runtimeDirectory,
        beforeRestartRuntimeSessionIds,
      );
      const revokedStatus = expectSuccess(
        runCli(root, ["integration", "status", "pi-rpc", "--json"]),
        integrationStatusPiRpcResultSchema.parse,
      );
      expect(revokedStatus.items[0]).toMatchObject({
        activeUnsettledPermits: 0,
        authorization: { state: "revoked" },
        nextAction: "plan_and_apply",
        revokingUnsettledPermits: 0,
      });
      await shutdownNode(root, node, "pi_rpc_product_shutdown_final");

      const survivors = [...piRpcProcessIds()].filter(
        (processId) => !baselineProcessIds.has(processId),
      );
      expect(survivors).toEqual([]);
      const telemetry = await readFile(
        join(runtimeDirectory, "events.ndjson"),
        "utf8",
      );
      expect(telemetry.includes(PI_ENTRY_PATH)).toBe(false);
      process.stdout.write(
        `${JSON.stringify({
          piRpcBuiltBoundary: {
            cliTimings,
            handshakeMilliseconds:
              probe.status === "ready"
                ? probe.handshakeMilliseconds
                : undefined,
            newSurvivors: survivors.length,
            observedConcurrentPiProcesses: 2,
            probePermitTerminalReason: "completed",
            processArgvObservation: "unavailable_process_title_rewritten",
            sessionCount: 2,
            sessionPermitTerminalReason: "revoked_after_start",
          },
        })}\n`,
      );
    },
    45_000,
  );
});
