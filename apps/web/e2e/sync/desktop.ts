/**
 * TEST INFRASTRUCTURE. The Desktop dev build with its timing probe
 * (`dev-sync-probe`, `apps/desktop/src-tauri/src/shell/sync_probe.rs`), attached to
 * a test Node: it launches without taking focus, stays hidden or minimized,
 * and answers the harness on a Unix socket. The launch fails, and the app
 * stops, if the app comes in front.
 */
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { copyFile, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import type { TestNode } from "../stack/node.ts";

import { askProbe, recordOf, stampsOf } from "./probe.ts";
import { type Usage, usageOf, webKitPids } from "./usage.ts";

/** The state the app keeps for a run. */
export type LaunchState = "hidden" | "minimized";

const TAURI_ROOT = fileURLToPath(
  new URL("../../../desktop/src-tauri", import.meta.url),
);
/** The probe build that `buildDesktop` makes. */
export const PROBE_BINARY = join(TAURI_ROOT, "target/debug/maia-desktop");
const PROFILE = "web-e2e";

/** How long the app has to open its probe socket. */
const READY_WITHIN_MS = 60_000;

const pause = (ms: number) =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

/** The bundle identifier and name a probe build runs as. */
export type Identity = {
  readonly identifier: string;
  readonly productName: string;
};

/**
 * The probe build's own identity: no channel's, so it never shares an
 * installed app's lock, data folder or macOS identity. channels.json does
 * not list it, so it runs on the MAIA_PROFILE and MAIA_HOME of its launch
 * and refuses to start without them.
 */
export const PROBE_IDENTITY: Identity = {
  identifier: "dev.maia.desktop.e2e",
  productName: "Maia E2E",
};

/** The probe build's config: `identity`, and a window that starts invisible, so nothing shows on screen at launch. */
const configOf = (identity: Identity) => ({
  app: {
    windows: [
      {
        fullscreen: false,
        height: 960,
        label: "main",
        minHeight: 640,
        minWidth: 960,
        resizable: true,
        title: identity.productName,
        visible: false,
        width: 1440,
      },
    ],
  },
  ...identity,
});

/**
 * Builds the probe binary (`target/debug/maia-desktop`) as `identity` and
 * copies it to `binary` when that names another path. The Tauri CLI first
 * builds the web export the app loads.
 */
export const buildDesktop = async (
  identity: Identity = PROBE_IDENTITY,
  binary: string = PROBE_BINARY,
) => {
  const folder = await mkdtemp("/tmp/maia-sync-build-");
  try {
    const config = join(folder, "tauri.json");
    await writeFile(config, JSON.stringify(configOf(identity)));
    execFileSync(
      "pnpm",
      [
        "--filter",
        "@maiaos/desktop",
        "exec",
        "tauri",
        "build",
        "--debug",
        "--no-bundle",
        "--config",
        config,
        "--features",
        "dev-node-executable,dev-sync-probe",
      ],
      { stdio: "inherit" },
    );
    if (binary !== PROBE_BINARY) await copyFile(PROBE_BINARY, binary);
  } finally {
    await rm(folder, { force: true, recursive: true });
  }
};

/** The process of the app in front. */
const frontPid = () => {
  const front = execFileSync("lsappinfo", ["front"]).toString().trim();
  const info = execFileSync("lsappinfo", ["info", "-only", "pid", front]);
  return Number(/pid\s*=\s*(\d+)/u.exec(info.toString())?.[1] ?? 0);
};

/** The Node's connection descriptor under its state root. */
const descriptorOf = async (root: string) => {
  const entries = await readdir(root, { recursive: true });
  const found = entries.find((entry) => entry.endsWith("connection.json"));
  if (found === undefined) throw new Error("The test Node has no descriptor.");
  return join(root, found);
};

/** What the harness asks of the running app. */
export type DesktopApp = {
  /** Fails when the app sits in front: the run must never take focus. */
  readonly expectBehind: () => void;
  /** Opens `path` in the app's page. */
  readonly go: (path: string) => Promise<void>;
  /** Picks the Node `key` names in the page's Node field; false while the field does not offer it. */
  readonly pick: (key: string) => Promise<boolean>;
  /** The app's process. */
  readonly pid: number;
  /** The epoch milliseconds the page's text first held each watched text. */
  readonly seen: () => Promise<Record<string, number>>;
  /** The script that stamps a watched text, which the web page runs too. */
  readonly source: () => Promise<string>;
  /** Whether the window shows on screen, and whether it sits in the Dock. */
  readonly state: () => Promise<{ minimized: boolean; visible: boolean }>;
  /** Stops the app and removes its socket folder. */
  readonly stop: () => Promise<void>;
  /** The page's path, visibility and first text, for a change it never showed. */
  readonly text: () => Promise<unknown>;
  /** CPU seconds and idle wakeups so far of the app and its WebKit helpers. */
  readonly usage: () => Usage;
  /** Starts stamping `text` in the page. */
  readonly watch: (text: string) => Promise<void>;
};

/** Ends `child`: SIGTERM, then SIGKILL after five seconds. */
const stopped = async (child: ChildProcess, tries = 20): Promise<void> => {
  if (child.exitCode !== null || child.signalCode !== null) return;
  if (tries === 20) child.kill("SIGTERM");
  if (tries === 0) {
    child.kill("SIGKILL");
    return;
  }
  await pause(250);
  return stopped(child, tries - 1);
};

/** Resolves once `socket` exists; fails when the app exits or the deadline passes. */
const opened = async (
  child: ChildProcess,
  socket: string,
  until = Date.now() + READY_WITHIN_MS,
): Promise<void> => {
  if (existsSync(socket)) return;
  if (child.exitCode !== null) throw new Error("Desktop exited at launch.");
  if (Date.now() > until) throw new Error("The Desktop probe never opened.");
  await pause(250);
  return opened(child, socket, until);
};

/** Fails when `child` sits in front: the run must never take focus. */
const expectBehindOf = (child: ChildProcess) => () => {
  if (frontPid() === child.pid)
    throw new Error("Desktop came in front during the run; it stops.");
};

/** The harness's handle on a launched app. */
const appOf = (
  child: ChildProcess,
  socket: string,
  helpers: readonly number[],
): Omit<DesktopApp, "pid" | "stop"> => {
  const command = async (line: string) => askProbe(socket, line);
  return {
    expectBehind: expectBehindOf(child),
    go: async (path) => {
      await command(`go ${JSON.stringify(path)}`);
    },
    pick: async (key) =>
      (await command(`pick ${JSON.stringify(key)}`)) === true,
    seen: async () => stampsOf(await command("read")),
    source: async () => String(await command("source")),
    state: async () => {
      const answer = recordOf(await command("state"));
      return {
        minimized: answer.minimized === true,
        visible: answer.visible === true,
      };
    },
    text: async () => command("text"),
    usage: () => usageOf([child.pid ?? 0, ...helpers]),
    watch: async (text) => {
      await command(`watch ${JSON.stringify(text)}`);
    },
  };
};

/** The WebKit helpers that started since `before`: the app's own. */
const helpersSince = (before: ReadonlySet<number>) =>
  [...webKitPids()].filter((pid) => !before.has(pid));

/** `app`, once it checked that it launched behind the app in front. */
const behind = <TApp extends Pick<DesktopApp, "expectBehind">>(app: TApp) => {
  app.expectBehind();
  return app;
};

/** The app's environment: the test Node's, its descriptor, profile and probe. */
const environmentOf = async (
  node: Pick<TestNode, "environment" | "root">,
  probe: { readonly socket: string; readonly state: LaunchState },
): Promise<NodeJS.ProcessEnv> => ({
  ...node.environment,
  ["MAIA_DESKTOP_NODE_DESCRIPTOR_PATH"]: await descriptorOf(node.root),
  ["MAIA_DESKTOP_SYNC_LAUNCH"]: probe.state,
  ["MAIA_DESKTOP_SYNC_PROBE"]: probe.socket,
  ["MAIA_PROFILE"]: PROFILE,
});

/**
 * Launches the probe build attached to `node`, in `state`, and waits for its
 * socket. Fails, and stops the app, when the app comes in front.
 */
export const launchDesktop = async (
  node: Pick<TestNode, "environment" | "root">,
  state: LaunchState,
  binary = PROBE_BINARY,
): Promise<DesktopApp> => {
  if (!existsSync(binary))
    throw new Error(`No Desktop probe build at ${binary}: run with --build.`);
  const folder = await mkdtemp("/tmp/maia-sync-");
  const socket = join(folder, "probe.sock");
  const before = webKitPids();
  const child = spawn(binary, [], {
    env: await environmentOf(node, { socket, state }),
    stdio: ["ignore", "ignore", "inherit"],
  });
  const stop = async () => {
    await stopped(child);
    await rm(folder, { force: true, recursive: true });
  };
  const app = await opened(child, socket)
    .then(() => behind(appOf(child, socket, helpersSince(before))))
    .catch(async (error: unknown) => {
      await stop();
      throw error;
    });
  return { ...app, pid: child.pid ?? 0, stop };
};
