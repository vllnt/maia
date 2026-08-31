import { type ChildProcess, spawn } from "node:child_process";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  type LocalNodeReadyRecord,
  localNodeReadyRecordSchema,
  MAIA_PROTOCOL_VERSION,
} from "@maiaos/protocol";
import { createLocalNodeClient } from "@maiaos/sdk";
import { createLocalNodeTransport } from "@maiaos/sdk/node";
import { afterEach, expect, it, vi } from "vitest";

import { encodeFrame } from "./framing.js";

const NODE_BIN_PATH = fileURLToPath(
  new URL("../../dist/bin/maia-node.mjs", import.meta.url),
);
const PROCESS_DEADLINE_MILLISECONDS = 8000;
const MAXIMUM_STDERR_BYTES = 64 * 1024;

vi.setConfig({ testTimeout: 15_000 });

type RunningNode = {
  readonly child: ChildProcess;
  readonly credentialPath: string;
  readonly readStderr: () => string;
  readonly ready: LocalNodeReadyRecord;
  readonly root: string;
};

const children = new Set<ChildProcess>();
const roots = new Set<string>();

const withDeadline = async <TValue>(
  promise: Promise<TValue>,
  label: string,
): Promise<TValue> => {
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`${label} exceeded its deadline.`));
    }, PROCESS_DEADLINE_MILLISECONDS);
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
    await withDeadline(waitForExit(child), "process cleanup");
  } catch {
    child.kill("SIGKILL");
    await waitForExit(child);
  }
};

afterEach(async () => {
  await Promise.all([...children].map((child) => stopChild(child)));
  await Promise.all(
    [...roots].map((root) => rm(root, { force: true, recursive: true })),
  );
  children.clear();
  roots.clear();
});

const collectBoundedStderr = (child: ChildProcess): (() => string) => {
  let output = "";
  child.stderr?.on("data", (chunk: Buffer) => {
    output = `${output}${chunk.toString("utf8")}`.slice(-MAXIMUM_STDERR_BYTES);
  });
  return () => output;
};

const waitForReadiness = (
  child: ChildProcess,
  readStderr: () => string,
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
          resolve(
            localNodeReadyRecordSchema.parse(
              JSON.parse(output.slice(0, newline)) as unknown,
            ),
          );
        } catch (error) {
          reject(
            error instanceof Error ? error : new Error("Invalid readiness."),
          );
        }
      };
      child.stdout?.on("data", onData);
      child.once("exit", (code) => {
        reject(new Error(`maia-node exited ${String(code)}: ${readStderr()}`));
      });
    }),
    "node readiness",
  );

const runtimeDirectory = async (root: string): Promise<string> => {
  const entries = await readdir(root, { withFileTypes: true });
  const directories = entries.filter((entry) => entry.isDirectory());
  if (directories.length !== 1 || directories[0] === undefined) {
    throw new Error("Expected exactly one isolated runtime directory.");
  }
  return join(root, directories[0].name);
};

const startNode = async (): Promise<RunningNode> => {
  // Unix-domain socket paths have a small platform bound; the isolated root
  // must stay short while ownership remains explicit in this test.
  const root = await mkdtemp(join(tmpdir(), "m-id-"));
  roots.add(root);
  const child = spawn(
    process.execPath,
    [NODE_BIN_PATH, "--desktop", "--json"],
    {
      env: Object.assign(
        {},
        process.env,
        Object.fromEntries([
          ["MAIA_NODE_TEST_COOPERATIVE_PROCESS_FIXTURE", "1"],
          ["MAIA_NODE_TEST_MODE", "1"],
          ["MAIA_NODE_TEST_RUNTIME_ROOT", root],
        ]),
      ),
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  children.add(child);
  const readStderr = collectBoundedStderr(child);
  const ready = await waitForReadiness(child, readStderr);
  const directory = await runtimeDirectory(root);
  return {
    child,
    credentialPath: join(directory, "auth.token"),
    readStderr,
    ready,
    root,
  };
};

const authenticatedStatusFrame = async (node: RunningNode): Promise<Buffer> => {
  const credential = await readFile(node.credentialPath, "utf8");
  return encodeFrame({
    authentication: {
      scheme: "maia.local.bearer/v1",
      token: credential.trim(),
    },
    request: {
      kind: "request",
      messageId: "ipc_disconnect_status_01",
      payload: { method: "node.status", parameters: {} },
      protocolVersion: MAIA_PROTOCOL_VERSION,
    },
  });
};

const disconnectAfterWrite = (address: string, frame: Buffer): Promise<void> =>
  withDeadline(
    new Promise((resolve, reject) => {
      const socket = createConnection(address);
      socket.once("connect", () => {
        socket.write(frame, () => socket.destroy());
      });
      socket.once("close", resolve);
      socket.once("error", (error: Error) => {
        if (
          "code" in error &&
          ["ECONNRESET", "EPIPE"].includes(String(error.code))
        ) {
          resolve();
          return;
        }
        reject(error);
      });
    }),
    "in-flight IPC disconnect",
  );

const disconnectBatches = async (
  address: string,
  frame: Buffer,
  remaining: number,
): Promise<void> => {
  if (remaining === 0) return;
  await Promise.all(
    Array.from({ length: 8 }, () => disconnectAfterWrite(address, frame)),
  );
  await disconnectBatches(address, frame, remaining - 1);
};

const escapedTransportFailure = (stderr: string): boolean =>
  /uncaughtException|unhandledRejection|UnhandledPromiseRejection|\bEPIPE\b|\bECONNRESET\b/u.test(
    stderr,
  );

it("keeps the built node alive when response peers disconnect in flight", async () => {
  const node = await startNode();
  const frame = await authenticatedStatusFrame(node);
  await disconnectBatches(node.ready.endpoint.address, frame, 4);

  expect(node.child.exitCode).toBeNull();
  expect(escapedTransportFailure(node.readStderr())).toBe(false);
  const client = createLocalNodeClient(
    createLocalNodeTransport({
      credentialPath: node.credentialPath,
      endpoint: node.ready.endpoint,
    }),
  );
  await expect(
    client.status({ messageId: "ipc_disconnect_proof_status_01" }),
  ).resolves.toMatchObject({
    instanceId: node.ready.instanceId,
    lifecycle: "ready",
  });
  await client.shutdown({ messageId: "ipc_disconnect_shutdown_01" });
  expect(await waitForExit(node.child)).toBe(0);
  expect(escapedTransportFailure(node.readStderr())).toBe(false);
});
