import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  type NodeApiReadyRecord,
  nodeApiReadyRecordSchema,
} from "@maiaos/protocol";
import { connectNodeApi } from "@maiaos/sdk/node";
import { afterEach, expect, it, vi } from "vitest";

import { builtNodeHeadroomEnvironment } from "../testing/built-node-environment.js";

const NODE_BIN = fileURLToPath(
  new URL("../../dist/bin/maia-node.mjs", import.meta.url),
);
const CLI_BIN = fileURLToPath(
  new URL("../../../../apps/cli/dist/bin/maia.mjs", import.meta.url),
);
const children = new Set<ChildProcess>();
const roots = new Set<string>();

vi.setConfig({ testTimeout: 20_000 });

const waitForExit = (child: ChildProcess): Promise<null | number> =>
  child.exitCode === null
    ? new Promise((resolve) => child.once("exit", resolve))
    : Promise.resolve(child.exitCode);

afterEach(async () => {
  await Promise.all(
    [...children].map(async (child) => {
      if (child.exitCode === null) child.kill("SIGKILL");
      await waitForExit(child);
    }),
  );
  await Promise.all(
    [...roots].map(async (root) => {
      await rm(root, { force: true, recursive: true });
    }),
  );
  children.clear();
  roots.clear();
});

const waitForReady = (child: ChildProcess): Promise<NodeApiReadyRecord> =>
  new Promise((resolve, reject) => {
    let output = "";
    const timer = setTimeout(() => {
      reject(new Error("Node readiness timed out."));
    }, 8000);
    child.stdout?.on("data", (chunk: Buffer) => {
      output += chunk.toString("utf8");
      const line = output
        .split("\n")
        .find((candidate) => candidate.includes('"maia.node-api.ready"'));
      if (line === undefined) return;
      clearTimeout(timer);
      try {
        resolve(nodeApiReadyRecordSchema.parse(JSON.parse(line) as unknown));
      } catch (error) {
        reject(
          error instanceof Error
            ? error
            : new Error("Node readiness was invalid."),
        );
      }
    });
    child.once("exit", () => {
      clearTimeout(timer);
      reject(new Error("Node exited before readiness."));
    });
  });

const testEnvironment = (root: string, node: boolean): NodeJS.ProcessEnv => {
  const environment = { ...process.env };
  environment[`${node ? "MAIA_NODE" : "MAIA_CLI"}_TEST_MODE`] = "1";
  environment[`${node ? "MAIA_NODE" : "MAIA_CLI"}_TEST_RUNTIME_ROOT`] = root;
  if (node) {
    Object.assign(environment, builtNodeHeadroomEnvironment);
    environment.MAIA_NODE_TEST_COOPERATIVE_PROCESS_FIXTURE = "1";
  }
  environment.MAIA_NODE_COMPILE_CACHE = "0";
  return environment;
};

const runCli = (root: string, arguments_: readonly string[]) => {
  const result = spawnSync(process.execPath, [CLI_BIN, ...arguments_], {
    encoding: "utf8",
    env: testEnvironment(root, false),
    maxBuffer: 64 * 1024,
    timeout: 8000,
  });
  expect(result.error).toBeUndefined();
  expect(result.status).toBe(0);
  return JSON.parse(result.stdout) as {
    readonly result: Record<string, unknown>;
  };
};

const initializeRepository = async (root: string): Promise<string> => {
  const repository = join(root, "repository");
  await mkdir(repository);
  await writeFile(join(repository, "README.md"), "monitor\n");
  const git = (arguments_: readonly string[]) =>
    spawnSync("/usr/bin/git", ["-C", repository, ...arguments_], {
      encoding: "utf8",
      timeout: 5000,
    });
  expect(git(["init", "--quiet"]).status).toBe(0);
  expect(git(["add", "README.md"]).status).toBe(0);
  expect(
    git([
      "-c",
      "user.name=Maia Test",
      "-c",
      "user.email=maia@example.invalid",
      "commit",
      "--quiet",
      "-m",
      "fixture",
    ]).status,
  ).toBe(0);
  return repository;
};

it("runs built CLI through SDK, IPC, loopback snapshot/SSE, and shutdown", async () => {
  const root = await mkdtemp(join(tmpdir(), "maia-monitor-"));
  roots.add(root);
  const child = spawn(process.execPath, [NODE_BIN, "--desktop", "--json"], {
    env: testEnvironment(root, true),
    stdio: ["ignore", "pipe", "pipe"],
  });
  children.add(child);
  await waitForReady(child);

  const repository = await initializeRepository(root);
  const added = runCli(root, ["project", "register", repository, "--json"]);
  const addedResult = added.result.result as {
    readonly projectId: string;
    readonly workspaceId: string;
  };
  const monitor = runCli(root, ["node", "monitor", "--json"]);
  const bootstrap = monitor.result.result as { readonly url: string };
  const url = new URL(bootstrap.url);
  const origin = url.origin;
  const token = new URLSearchParams(url.hash.slice(1)).get("bootstrap");
  expect(origin).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/u);
  expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/u);

  const exchange = await fetch(`${origin}/api/v1/bootstrap`, {
    headers: { authorization: `Bearer ${String(token)}`, origin },
    method: "POST",
  });
  expect(exchange.status).toBe(200);
  expect(exchange.headers.get("set-cookie")).toBeNull();
  const exchangeBody = (await exchange.json()) as { readonly token: string };
  expect(exchangeBody.token).toMatch(/^[A-Za-z0-9_-]{43}$/u);
  const snapshotResponse = await fetch(`${origin}/api/v1/snapshot`, {
    body: "{}",
    headers: new Headers([
      ["authorization", `Bearer ${exchangeBody.token}`],
      ["content-type", "application/json"],
      ["origin", origin],
    ]),
    method: "POST",
  });
  expect(snapshotResponse.status).toBe(200);
  const snapshot = (await snapshotResponse.json()) as {
    readonly projection: {
      readonly graph: {
        readonly edges: readonly unknown[];
        readonly nodes: readonly unknown[];
      };
      readonly projects: readonly { readonly id: string }[];
      readonly runtimes: readonly unknown[];
      readonly summary: {
        readonly applicationReadCount: number;
        readonly applicationReadLimit: number;
        readonly projectCount: number;
      };
    };
  };
  expect(snapshot.projection.projects.map((project) => project.id)).toContain(
    addedResult.projectId,
  );
  expect(snapshot.projection.summary).toMatchObject({
    applicationReadLimit: 12,
    projectCount: 1,
  });
  expect(snapshot.projection.summary.applicationReadCount).toBeLessThanOrEqual(
    12,
  );
  expect(snapshot.projection.runtimes).toHaveLength(1);
  expect(snapshot.projection.graph.nodes.length).toBeGreaterThan(3);
  expect(snapshot.projection.graph.edges.length).toBeGreaterThan(0);

  const streamAbort = new AbortController();
  const stream = await fetch(`${origin}/api/v1/events`, {
    headers: { authorization: `Bearer ${exchangeBody.token}` },
    signal: streamAbort.signal,
  });
  const event = await stream.body?.getReader().read();
  expect(Buffer.from(event?.value ?? []).toString("utf8")).toContain(
    "event: refresh",
  );
  streamAbort.abort();

  const connection = await connectNodeApi({ runtimeRootOverride: root });
  await connection.client.shutdown({
    messageId: `request_${randomUUID().replaceAll("-", "")}`,
  });
  expect(await waitForExit(child)).toBe(0);
  children.delete(child);
});
