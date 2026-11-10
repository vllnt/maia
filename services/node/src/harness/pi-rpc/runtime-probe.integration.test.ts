import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readdir, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

import { nodeApiReadyRecordSchema } from "@maiaos/protocol";
import { resolveCurrentLocalNodeProfileLocation } from "@maiaos/protocol/node-profile";
import { connectNodeApi } from "@maiaos/sdk/node";
import { afterEach, describe, expect, it } from "vitest";

import { builtNodeHeadroomEnvironment } from "../../testing/built-node-environment.js";

import {
  type PiRpcAuthorizationProjection,
  projectPiRpcAuthorization,
  readActivePiRpcAuthorization,
} from "./authorization/index.js";
import { resolvePiRpcArtifact } from "./contract/index.js";
import {
  authorizationMatchesPiRpcArtifact,
  projectPiRpcArtifactAuthorization,
} from "./runtime-probe.js";

const NODE_BIN_PATH = fileURLToPath(
  new URL("../../../dist/bin/maia-node.mjs", import.meta.url),
);
const PI_ENTRY_PATH =
  "/opt/homebrew/lib/node_modules/@earendil-works/pi-coding-agent/dist/cli.js";
const NODE_24_PATH = "/opt/homebrew/opt/node@24/bin/node";
const PRODUCT_PATH =
  "/opt/homebrew/opt/node@24/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin";
const PROCESS_DEADLINE_MS = 8000;
const MAX_OUTPUT_BYTES = 64 * 1024;

const proofRequested = process.env.MAIA_REAL_PI_RPC_EVIDENCE === "1";

type PermitRow = {
  readonly ownerKind: string;
  readonly processTreeId: null | string;
  readonly startedAt: null | string;
  readonly state: string;
  readonly terminalReason: null | string;
};

const roots = new Set<string>();
const children = new Set<ChildProcess>();

const withDeadline = async <T>(
  promise: Promise<T>,
  label: string,
): Promise<T> => {
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<never>((_resolve, reject) => {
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
  return bytes.byteLength <= maximumBytes
    ? value
    : removeOverflowCharacter(
        bytes.subarray(0, maximumBytes).toString("utf8"),
        maximumBytes,
      );
};

const collectOutput = (child: ChildProcess) => {
  let stderr = "";
  let stdout = "";
  let totalBytes = 0;
  const append = (current: string, chunk: Buffer): string => {
    const remainingBytes = Math.max(0, MAX_OUTPUT_BYTES - totalBytes);
    const retained = truncateUtf8(chunk.toString("utf8"), remainingBytes);
    totalBytes += Buffer.byteLength(retained, "utf8");
    return current + retained;
  };
  child.stderr?.on("data", (chunk: Buffer) => {
    stderr = append(stderr, chunk);
  });
  child.stdout?.on("data", (chunk: Buffer) => {
    stdout = append(stdout, chunk);
  });
  return { stderr: () => stderr, stdout: () => stdout };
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
          nodeApiReadyRecordSchema.parse(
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
        ...builtNodeHeadroomEnvironment,
        ["MAIA_NODE_COMPILE_CACHE"]: "0",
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

const shutdownNode = async (
  root: string,
  child: ChildProcess,
  messageId: string,
): Promise<void> => {
  const connection = await connectNodeApi({ runtimeRootOverride: root });
  await connection.client.shutdown({ messageId });
  expect(await withDeadline(waitForExit(child), "node shutdown")).toBe(0);
  children.delete(child);
};

type PiRpcProcess = {
  readonly command: string;
  readonly pid: number;
};

const parsePiRpcProcess = (line: string): PiRpcProcess | undefined => {
  const match = /^\s*(\d+)\s+(.+)$/u.exec(line);
  if (match === null) return;
  const pid = Number.parseInt(match[1] ?? "", 10);
  const command = match[2] ?? "";
  if (!Number.isSafeInteger(pid) || pid <= 0 || command.trim() !== "pi") {
    return;
  }
  return { command, pid };
};

const piRpcProcessIds = (): ReadonlySet<number> => {
  const sample = spawnSync("/bin/ps", ["-axo", "pid=,command="], {
    encoding: "utf8",
    maxBuffer: 1024 * 1024,
    timeout: PROCESS_DEADLINE_MS,
  });
  expect(sample.status, sample.stderr).toBe(0);
  return new Set(
    sample.stdout
      .split("\n")
      .map(parsePiRpcProcess)
      .filter((process_): process_ is PiRpcProcess => process_ !== undefined)
      .map(({ pid }) => pid),
  );
};

const runtimeDirectoryFor = (root: string): string =>
  resolveCurrentLocalNodeProfileLocation({
    profile: "default",
    runtimeRootOverride: root,
  }).runtimeDirectory;

const readPermits = (runtimeDirectory: string): readonly PermitRow[] => {
  const database = new DatabaseSync(join(runtimeDirectory, "maia.sqlite"), {
    readOnly: true,
  });
  try {
    return database
      .prepare(
        `SELECT owner_kind AS ownerKind, process_tree_id AS processTreeId,
           started_at AS startedAt, state, terminal_reason AS terminalReason
         FROM pi_rpc_authorization_permits ORDER BY sequence`,
      )
      .all() as unknown as readonly PermitRow[];
  } finally {
    database.close();
  }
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
    throw error;
  });
  expect(entries).toEqual([]);
};

describe("built real Pi RPC no-model probe boundary", () => {
  it.runIf(proofRequested)(
    "preserves authorization, restart, probe settlement, revocation, and cleanup",
    async () => {
      expect({
        architecture: process.arch,
        node: process.versions.node,
        platform: process.platform,
      }).toEqual({
        architecture: "arm64",
        node: "24.22.1",
        platform: "darwin",
      });
      expect(
        [PI_ENTRY_PATH, NODE_24_PATH, NODE_BIN_PATH].every(existsSync),
      ).toBe(true);
      expect(await realpath(NODE_24_PATH)).toBe(process.execPath);

      const root = await realpath(await mkdtemp(join(tmpdir(), "m-p-")));
      roots.add(root);
      const baselineProcessIds = piRpcProcessIds();
      let node = await startNode(root);
      let connection = await connectNodeApi({ runtimeRootOverride: root });

      const initialStatus = await connection.client.statusPiRpcIntegration(
        { integration: "pi-rpc" },
        { messageId: "pi_rpc_probe_status_initial" },
      );
      expect(initialStatus.items).toEqual([
        {
          authorizationAvailable: false,
          nextAction: "plan_and_apply",
          reason: "no_authorization",
        },
      ]);
      const deniedProbe = await connection.client.probeRuntime(
        { runtime: "pi-rpc" },
        { messageId: "pi_rpc_probe_denied" },
      );
      expect(deniedProbe).toMatchObject({
        adapter: "pi-rpc",
        reason: "integration_not_authorized",
        status: "unavailable",
      });
      expect(piRpcProcessIds()).toEqual(baselineProcessIds);

      const planned = await connection.client.planPiRpcIntegration(
        { integration: "pi-rpc" },
        { messageId: "pi_rpc_probe_plan" },
      );
      expect(planned.plan.target).toMatchObject({
        adapter: "pi-rpc",
        entry: { path: PI_ENTRY_PATH },
        interpreter: { version: "24.22.1" },
        ownerKinds: ["pi-rpc-probe", "pi-rpc-session"],
      });
      const applied = await connection.client.applyPiRpcIntegration(
        {
          commandId: "pi_rpc_probe_apply",
          planId: planned.plan.planId,
        },
        { messageId: "pi_rpc_probe_apply_request" },
      );
      expect(applied).toMatchObject({
        authorization: { state: "active" },
        outcome: "applied",
      });

      await shutdownNode(root, node, "pi_rpc_probe_shutdown_before_restart");
      node = await startNode(root);
      connection = await connectNodeApi({ runtimeRootOverride: root });

      const restartedStatus = await connection.client.statusPiRpcIntegration(
        { integration: "pi-rpc" },
        { messageId: "pi_rpc_probe_status_restarted" },
      );
      expect(restartedStatus.items[0]).toMatchObject({
        activeUnsettledPermits: 0,
        authorization: { state: "active" },
        authorizationAvailable: true,
        nextAction: "none",
        revokingUnsettledPermits: 0,
      });

      const runtimeDirectory = runtimeDirectoryFor(root);
      const persistedAuthorization = readActiveAuthorization(runtimeDirectory);
      const persistedArtifact = persistedAuthorization.artifact;
      expect(
        projectPiRpcArtifactAuthorization(
          resolvePiRpcArtifact({
            interpreterPath: persistedArtifact.interpreterPath,
            piExecutablePath: PI_ENTRY_PATH,
          }),
        ),
      ).toEqual(persistedArtifact);
      expect(
        authorizationMatchesPiRpcArtifact(
          persistedAuthorization,
          resolvePiRpcArtifact({
            interpreterPath: persistedArtifact.interpreterPath,
            piExecutablePath: "/opt/homebrew/bin/pi",
          }),
        ),
      ).toBe(true);

      const probe = await connection.client.probeRuntime(
        { runtime: "pi-rpc" },
        { messageId: "pi_rpc_probe_ready" },
      );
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

      const removed = await connection.client.removePiRpcIntegration(
        { commandId: "pi_rpc_probe_remove", integration: "pi-rpc" },
        { messageId: "pi_rpc_probe_remove_request" },
      );
      expect(removed).toMatchObject({
        authorization: { state: "revoked" },
        outcome: "revoked",
        remainingUnsettledPermits: 0,
      });
      const revokedStatus = await connection.client.statusPiRpcIntegration(
        { integration: "pi-rpc" },
        { messageId: "pi_rpc_probe_status_revoked" },
      );
      expect(revokedStatus.items[0]).toMatchObject({
        activeUnsettledPermits: 0,
        authorization: { state: "revoked" },
        nextAction: "plan_and_apply",
        revokingUnsettledPermits: 0,
      });

      await shutdownNode(root, node, "pi_rpc_probe_shutdown_final");
      const survivors = [...piRpcProcessIds()].filter(
        (processId) => !baselineProcessIds.has(processId),
      );
      expect(survivors).toEqual([]);
      const telemetry = await readFile(
        join(runtimeDirectory, "events.ndjson"),
        "utf8",
      );
      expect(telemetry.includes(PI_ENTRY_PATH)).toBe(false);
    },
    30_000,
  );
});
