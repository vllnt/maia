/**
 * TEST INFRASTRUCTURE. This folder is never shipped. It starts the built Node
 * in test mode under a fresh root. In relay mode a static site serves the
 * panel's build and the relay (`relay.ts`) answers the panel's operation path
 * with the test Node's own credential; in served mode (`served.ts`) the Node
 * serves the build at `/panel/` itself and the panel signs in with a pairing
 * code, as a person does.
 *
 * Nothing here imports from `services/node`; the setup lines for the Node's
 * environment come from its test helpers by copy.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import type { LocalNodeClient, MaiaTransport } from "@maiaos/sdk";
import { connectNodeApi, createNodeApiTransport } from "@maiaos/sdk/node";

import {
  makeTemporaryDirectory,
  type TemporaryDirectory,
} from "../../../../scripts/lib/temporary-directory.mjs";

const NODE_BIN = fileURLToPath(
  new URL("../../../../services/node/dist/bin/maia-node.mjs", import.meta.url),
);
const PROFILE = "panel-e2e";
const READY_LINE = '"maia.node-api.ready"';
const READY_TIMEOUT_MS = 60_000;
const EXIT_TIMEOUT_MS = 15_000;
const STDERR_TAIL = 4000;

/** A Node started for one test run. */
export type TestNode = {
  /** The SDK client of the test Node, for seeding. */
  readonly client: LocalNodeClient;
  /** The environment the Node runs in; a CLI run against it takes the same. */
  readonly environment: Readonly<Record<string, string>>;
  /** The Node's loopback origin, for example `http://127.0.0.1:41000`. */
  readonly origin: string;
  /** The fresh temporary root that holds the Node's whole state. */
  readonly root: string;
  /** Shuts the Node down with `node.shutdown` and removes the root. */
  readonly stop: () => Promise<void>;
  /** The Node API transport with the test Node's own credential: Node.js side. */
  readonly transport: MaiaTransport;
};

type Launched = {
  readonly child: ChildProcess;
  readonly stderr: () => string;
};

/** What a spec asks of the test Node. */
export type TestNodeOptions = {
  /** The panel build the Node serves at `/panel/`; without one it serves none. */
  readonly panelDirectory?: string;
};

const environmentOf = (
  root: string,
  options: TestNodeOptions,
): Record<string, string> =>
  Object.fromEntries<string>([
    ["HOME", root],
    // The test hook that lets a test-mode Linux Node run Git for a Project.
    ["MAIA_NODE_TEST_COOPERATIVE_PROCESS_FIXTURE", "1"],
    ...(options.panelDirectory === undefined
      ? []
      : [["MAIA_NODE_TEST_PANEL_DIRECTORY", options.panelDirectory] as const]),
    ["MAIA_TEST_MODE", "1"],
    ["PATH", `${dirname(process.execPath)}:/usr/bin:/bin`],
    ["TMPDIR", root],
    ["USERPROFILE", root],
    ["XDG_RUNTIME_DIR", join(root, "run")],
    ["XDG_STATE_HOME", join(root, "state")],
  ]);

/** Resolves on the Node's ready line; rejects when the Node exits first or runs out of time. */
const whenReady = ({ child, stderr }: Launched) =>
  new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`The test Node was not ready in time.\n${stderr()}`));
    }, READY_TIMEOUT_MS);
    let pending = "";
    child.stdout?.on("data", (chunk: Buffer) => {
      const lines = (pending + chunk.toString("utf8")).split("\n");
      pending = lines.pop() ?? "";
      if (!lines.some((line) => line.includes(READY_LINE))) return;
      clearTimeout(timer);
      resolve();
    });
    child.once("exit", (code) => {
      clearTimeout(timer);
      reject(
        new Error(
          `The test Node exited with ${String(code)} first.\n${stderr()}`,
        ),
      );
    });
  });

/** Starts the Node under the root, in test mode, and waits for its ready line. */
const launch = async (
  root: string,
  environment: Readonly<Record<string, string>>,
): Promise<ChildProcess> => {
  await Promise.all(
    [".maia", "run", "state"].map((name) =>
      mkdir(join(root, name), { mode: 0o700, recursive: true }),
    ),
  );
  // The Node reads the host's live load, memory and disk before it admits a
  // Session, so a busy machine would refuse a test's Session. The root holds
  // every file of the Node's profile (`runtime.root`).
  await writeFile(
    join(root, ".maia", "config.toml"),
    `[node]\nheadroom_enabled = false\n[runtime]\nroot = ${JSON.stringify(root)}\n`,
  );
  const child = spawn(
    process.execPath,
    [NODE_BIN, "--desktop", "--profile", PROFILE, "--json"],
    { cwd: root, env: environment, stdio: ["ignore", "pipe", "pipe"] },
  );
  let stderr = "";
  child.stderr.on("data", (chunk: Buffer) => {
    stderr = (stderr + chunk.toString("utf8")).slice(-STDERR_TAIL);
  });
  await whenReady({ child, stderr: () => stderr }).catch((error: unknown) => {
    child.kill("SIGKILL");
    throw error;
  });
  return child;
};

const exited = (child: ChildProcess) =>
  new Promise<void>((resolve) => {
    if (child.exitCode === null)
      child.once("exit", () => {
        resolve();
      });
    else resolve();
  });

const waitForExit = async (child: ChildProcess) => {
  const timer = setTimeout(() => {
    child.kill("SIGKILL");
  }, EXIT_TIMEOUT_MS);
  await exited(child);
  clearTimeout(timer);
};

const nodeTransport = (
  credentialPath: string,
  endpoint: Parameters<typeof createNodeApiTransport>[0]["endpoint"],
) =>
  createNodeApiTransport({
    credential: async () => {
      const text = await readFile(credentialPath, "utf8");
      return text.trim();
    },
    endpoint,
  });

/** Connects the SDK to the started Node; stopping it shuts the Node down and removes the root. */
const connect = async (
  { path: root, remove }: TemporaryDirectory,
  environment: Readonly<Record<string, string>>,
  child: ChildProcess,
): Promise<TestNode> => {
  const { client, descriptor } = await connectNodeApi({
    profile: PROFILE,
    runtimeRootOverride: root,
  });
  return {
    client,
    environment,
    origin: descriptor.endpoint.origin,
    root,
    stop: async () => {
      await client.shutdown({ messageId: "panel_e2e_shutdown" });
      await waitForExit(child);
      remove();
    },
    transport: nodeTransport(descriptor.credentialPath, descriptor.endpoint),
  };
};

/**
 * Starts the built Node in test mode under a fresh root, and connects the SDK
 * to it. Build the Node first: `pnpm --filter @maiaos/node... build`.
 */
export const startTestNode = async (
  options: TestNodeOptions = {},
): Promise<TestNode> => {
  if (!existsSync(NODE_BIN)) {
    throw new Error(
      `The built Node is missing at ${NODE_BIN}. Build it first: pnpm --filter @maiaos/node... build`,
    );
  }
  const root = makeTemporaryDirectory("/tmp/m-panel-");
  const environment = environmentOf(root.path, options);
  const child = await launch(root.path, environment).catch((error: unknown) => {
    root.remove();
    throw error;
  });
  return connect(root, environment, child);
};
