import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { connectNodeApi } from "@maiaos/sdk/node";
import { Effect } from "effect";
import { afterEach, expect, it, vi } from "vitest";

import { builtNodeHeadroomEnvironment } from "../../testing/built-node-environment.js";

import { type DrainClient, drainToIdle } from "./drain.js";

const NODE_BIN = fileURLToPath(
  new URL("../../../dist/bin/maia-node.mjs", import.meta.url),
);
const CLI_BIN = fileURLToPath(
  new URL("../../../../../apps/cli/dist/bin/maia.mjs", import.meta.url),
);
const children = new Set<ChildProcess>();
const roots = new Set<string>();

vi.setConfig({ testTimeout: 60_000 });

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
    [...roots].map((root) => rm(root, { force: true, recursive: true })),
  );
  children.clear();
  roots.clear();
});

const waitForReady = (child: ChildProcess): Promise<void> =>
  new Promise((resolve, reject) => {
    let output = "";
    const timer = setTimeout(() => {
      reject(new Error("Node readiness timed out."));
    }, 8000);
    child.stdout?.on("data", (chunk: Buffer) => {
      output += chunk.toString("utf8");
      if (!output.includes('"maia.node-api.ready"')) return;
      clearTimeout(timer);
      resolve();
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

const registerProject = async (root: string): Promise<void> => {
  const repository = join(root, "repository");
  await mkdir(repository);
  await writeFile(join(repository, "README.md"), "drain\n");
  const git = (arguments_: readonly string[]) =>
    spawnSync("/usr/bin/git", ["-C", repository, ...arguments_], {
      encoding: "utf8",
      timeout: 5000,
    });
  git(["init", "--quiet"]);
  git(["add", "README.md"]);
  git([
    "-c",
    "user.name=Maia Test",
    "-c",
    "user.email=maia@example.invalid",
    "commit",
    "--quiet",
    "-m",
    "fixture",
  ]);
  const registered = spawnSync(
    process.execPath,
    [CLI_BIN, "--json", "project", "register", repository],
    { encoding: "utf8", env: testEnvironment(root, false), timeout: 8000 },
  );
  expect(registered.status).toBe(0);
};

type Sdk = Awaited<ReturnType<typeof connectNodeApi>>["client"];

const lift =
  <TParameters, TResult>(
    call: (
      parameters: TParameters,
      options: { readonly messageId: string },
    ) => Promise<TResult>,
  ) =>
  (parameters: TParameters, options: { readonly messageId: string }) =>
    Effect.tryPromise(() => call(parameters, options));

/** The built Node's promise client as the Effect calls a drain makes. */
const asDrainClient = (sdk: Sdk): DrainClient =>
  ({
    confirmHoldPlace: lift(sdk.confirmHoldPlace.bind(sdk)),
    confirmHoldRelease: lift(sdk.confirmHoldRelease.bind(sdk)),
    listHolds: lift(sdk.listHolds.bind(sdk)),
    listProjects: lift(sdk.listProjects.bind(sdk)),
    listSessions: lift(sdk.listSessions.bind(sdk)),
    listTurnQueue: lift(sdk.listTurnQueue.bind(sdk)),
    previewHoldPlace: lift(sdk.previewHoldPlace.bind(sdk)),
    previewHoldRelease: lift(sdk.previewHoldRelease.bind(sdk)),
  }) satisfies DrainClient;

it("drains a built Node: holds its Projects, finds it idle and releases the hold", async () => {
  const root = await mkdtemp(join(tmpdir(), "maia-drain-"));
  roots.add(root);
  const child = spawn(process.execPath, [NODE_BIN, "--desktop", "--json"], {
    env: testEnvironment(root, true),
    stdio: ["ignore", "pipe", "pipe"],
  });
  children.add(child);
  child.stderr?.resume();
  await waitForReady(child);
  await registerProject(root);

  const connection = await connectNodeApi({ runtimeRootOverride: root });
  await Effect.runPromise(
    drainToIdle(asDrainClient(connection.client), "integration"),
  );
  const holds = await connection.client.listHolds(
    { limit: 10 },
    { messageId: "request_list" },
  );
  expect(holds.items).toHaveLength(1);
  expect(holds.items[0]).toMatchObject({
    reason: "Node update",
    revision: "2",
    running: "keep",
    state: "released",
  });

  await connection.client.shutdown({ messageId: "request_shutdown" });
  expect(await waitForExit(child)).toBe(0);
  children.delete(child);
});
