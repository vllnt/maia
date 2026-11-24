/**
 * TEST INFRASTRUCTURE. This folder is never shipped. It starts the built Node
 * in test mode under a fresh root, as the panel's own end-to-end tests do, but
 * with the one setting the web app adds: the Node's `panel_origin` is the
 * HTTPS origin of the front, so the Node admits the page that the front
 * serves.
 */
import {
  type ChildProcess,
  type ChildProcessByStdio,
  execFile,
  spawn,
} from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import type { LocalNodeClient } from "@maiaos/sdk";
import { connectNodeApi } from "@maiaos/sdk/node";

const run = promisify(execFile);

const REPOSITORY_ROOT = fileURLToPath(new URL("../../..", import.meta.url));
const NODE_BIN = join(REPOSITORY_ROOT, "services/node/dist/bin/maia-node.mjs");
const CLI_BIN = join(REPOSITORY_ROOT, "apps/cli/dist/bin/maia.mjs");
const PROFILE = "web-e2e";
const READY_LINE = '"maia.node-api.ready"';
const READY_TIMEOUT_MS = 60_000;
const EXIT_TIMEOUT_MS = 15_000;
const STDERR_TAIL = 4000;

/** A Node started for one run. */
export type TestNode = {
  readonly client: LocalNodeClient;
  /** The environment the Node runs in; a CLI run against it takes the same. */
  readonly environment: NodeJS.ProcessEnv;
  /** The Node's loopback origin, for example `http://127.0.0.1:41000`. */
  readonly origin: string;
  /** The fresh temporary root that holds the Node's whole state. */
  readonly root: string;
  /** Shuts the Node down with `node.shutdown` and removes the root. */
  readonly stop: () => Promise<void>;
};

/** Next's types make `NODE_ENV` a required key of every environment. */
const environmentOf = (root: string): NodeJS.ProcessEnv => ({
  ["HOME"]: root,
  ["MAIA_CLI_TEST_RUNTIME_ROOT"]: root,
  ["MAIA_HOME"]: join(root, "maia-home"),
  ["MAIA_NODE_HEADROOM_ENABLED"]: "false",
  // The test hook that lets a test-mode Linux Node run Git for a Project.
  ["MAIA_NODE_TEST_COOPERATIVE_PROCESS_FIXTURE"]: "1",
  ["MAIA_NODE_TEST_PANEL_DIRECTORY"]: join(root, "panel"),
  ["MAIA_NODE_TEST_RUNTIME_ROOT"]: root,
  ["MAIA_TEST_MODE"]: "1",
  ["NODE_ENV"]: "test",
  ["PATH"]: `${dirname(process.execPath)}:/usr/bin:/bin`,
  ["TMPDIR"]: root,
  ["USERPROFILE"]: root,
  ["XDG_RUNTIME_DIR"]: join(root, "run"),
  ["XDG_STATE_HOME"]: join(root, "state"),
});

/**
 * The folders and files the Node reads at start: its `config.toml` with the
 * front's origin, and a stand-in page for the `/panel/` route, which the Node
 * mounts when an asset folder exists. The web app serves no page there.
 */
const prepare = async (root: string, panelOrigin: string) => {
  await Promise.all(
    ["maia-home", "panel", "run", "state"].map((name) =>
      mkdir(join(root, name), { mode: 0o700, recursive: true }),
    ),
  );
  await writeFile(
    join(root, "maia-home", "config.toml"),
    `[node]\npanel_origin = "${panelOrigin}"\n`,
  );
  await writeFile(
    join(root, "panel", "index.html"),
    "<!doctype html><title>Maia</title>\n",
  );
};

/** The last bytes a stream wrote, as text, kept up to date while the process runs. */
const tailOf = (stream: Readable) => {
  const tail = { text: "" };
  stream.on("data", (chunk: Buffer) => {
    tail.text = (tail.text + chunk.toString("utf8")).slice(-STDERR_TAIL);
  });
  return tail;
};

/** Resolves on the Node's ready line; rejects when it exits first or runs out of time. */
const whenReady = (
  child: ChildProcessByStdio<null, Readable, Readable>,
  stderr: { readonly text: string },
) =>
  new Promise<ChildProcess>((resolve, reject) => {
    const stdout = tailOf(child.stdout);
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`The Node was not ready in time.\n${stderr.text}`));
    }, READY_TIMEOUT_MS);
    child.stdout.on("data", () => {
      if (!stdout.text.includes(READY_LINE)) return;
      clearTimeout(timer);
      resolve(child);
    });
    child.once("exit", (code) => {
      clearTimeout(timer);
      reject(
        new Error(`The Node exited with ${String(code)}.\n${stderr.text}`),
      );
    });
  });

/** Starts the Node under the root and waits for its ready line. */
const launch = (root: string, environment: NodeJS.ProcessEnv) => {
  const child = spawn(
    process.execPath,
    [NODE_BIN, "--desktop", "--profile", PROFILE, "--json"],
    { cwd: root, env: environment, stdio: ["ignore", "pipe", "pipe"] },
  );
  return whenReady(child, tailOf(child.stderr));
};

const waitForExit = (child: ChildProcess) =>
  new Promise<void>((resolve) => {
    if (child.exitCode !== null) {
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
    }, EXIT_TIMEOUT_MS);
    child.once("exit", () => {
      clearTimeout(timer);
      resolve();
    });
  });

/**
 * Starts the built Node in test mode under a fresh root and connects the SDK
 * to it. Build the Node first: `pnpm --filter "@maiaos/node..." build`.
 */
export const startNode = async (panelOrigin: string): Promise<TestNode> => {
  const root = await mkdtemp("/tmp/m-web-");
  const environment = environmentOf(root);
  await prepare(root, panelOrigin);
  const child = await launch(root, environment).catch(
    async (error: unknown) => {
      await rm(root, { force: true, recursive: true });
      throw error;
    },
  );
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
      await client.shutdown({ messageId: "web_e2e_shutdown" });
      await waitForExit(child);
      await rm(root, { force: true, recursive: true });
    },
  };
};

const fieldOf = (value: unknown, name: string): unknown =>
  typeof value === "object" && value !== null
    ? Reflect.get(value, name)
    : undefined;

/**
 * The sign-in link that `maia panel open --json` prints for the front, run
 * with the built CLI as a person does at the terminal. A code works once, so
 * each call mints a new link.
 */
export const pairingLink = async (
  node: TestNode,
  frontOrigin: string,
): Promise<string> => {
  const { stdout } = await run(
    process.execPath,
    [
      CLI_BIN,
      "--profile",
      PROFILE,
      "--json",
      "panel",
      "open",
      "--origin",
      frontOrigin,
      "--command-id",
      `command_web_open_${randomUUID().replaceAll("-", "")}`,
      "--yes",
    ],
    { cwd: node.root, env: { ...node.environment } },
  );
  const printed: unknown = JSON.parse(stdout);
  const link = fieldOf(fieldOf(fieldOf(printed, "result"), "result"), "url");
  if (typeof link !== "string")
    throw new Error(`maia panel open printed no link: ${stdout}`);
  return link;
};
