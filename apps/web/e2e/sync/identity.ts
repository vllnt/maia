/**
 * TEST INFRASTRUCTURE. DESKTOP-IDENTITY: a worktree's dev build runs next
 * to a running app of another identity, as next to an installed Maia Dev,
 * and neither touches the other. Two test Nodes and two Desktop probe builds
 * (`dev-sync-probe`), which launch hidden without taking focus and share
 * one `HOME`, as two apps of one person do:
 *
 * - the worktree build refuses to start, naming channels.json and its
 *   identifier, when no MAIA_PROFILE and MAIA_HOME name its own profile
 *   and home, and leaves no data folder;
 * - with them it starts while the other app runs, under the identifier
 *   `pnpm dev:desktop` derives from this worktree, each app keeps its own
 *   data folder, and each reaches its own Node alone.
 *
 *   node apps/web/e2e/sync/identity.ts --running <identifier> [--build]
 *
 * `--running` is the identity of the app already running. Pass one that no
 * app of yours holds, such as `dev.maia.desktop.dev` on a Mac without Maia
 * Dev.
 * `--build` builds both probes and exits; build the Node and the CLI first.
 */
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import process from "node:process";

import { development } from "../../../desktop/scripts/development.mjs";
import { seedBare } from "../seed/seed.ts";
import { startNode, type TestNode } from "../stack/node.ts";

import {
  buildDesktop,
  type DesktopApp,
  launchDesktop,
  PROBE_BINARY,
} from "./desktop.ts";

const argument = (name: string) => {
  const index = process.argv.indexOf(name);
  return index === -1 ? "" : (process.argv[index + 1] ?? "");
};

const { channel } = development(process.env);
const WORKTREE = {
  identifier: channel.identifier,
  productName: channel.productName,
};
const RUNNING = {
  identifier: argument("--running"),
  productName: "Maia Running",
};
const BINARY = {
  running: `${PROBE_BINARY}-running`,
  worktree: `${PROBE_BINARY}-worktree`,
};

/** The exit code of a shell that refuses its identity (EX_CONFIG). */
const REFUSED = 78;
const SETTLE_MS = 8000;

const pause = (ms: number) =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

const check = (holds: boolean, claim: string) => {
  if (!holds) throw new Error(`FAIL ${claim}`);
  console.info(`PASS ${claim}`);
};

const dataFolder = (home: string, identifier: string) =>
  join(home, "Library", "Application Support", identifier);

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** The loopback ports `pid` holds established TCP connections to. */
const peerPorts = (pid: number): ReadonlySet<number> => {
  const answer = spawnSync(
    "lsof",
    ["-nP", "-a", "-iTCP", "-sTCP:ESTABLISHED", "-p", String(pid), "-Fn"],
    { encoding: "utf8" },
  );
  return new Set(
    [...answer.stdout.matchAll(/->127\.0\.0\.1:(\d+)/gu)].map((match) =>
      Number(match[1]),
    ),
  );
};

const portOf = (node: TestNode) => Number(new URL(node.origin).port);

/** Each app reaches its own Node's port and no other. */
const ownNodeOnly = (app: DesktopApp, own: TestNode, other: TestNode) => {
  const ports = peerPorts(app.pid);
  return ports.has(portOf(own)) && !ports.has(portOf(other));
};

/** Without MAIA_PROFILE and MAIA_HOME the worktree build refuses at start. */
const refusesWithoutItsProfile = (home: string) => {
  const answer = spawnSync(BINARY.worktree, [], {
    encoding: "utf8",
    env: { ["HOME"]: home, ["NODE_ENV"]: "test", ["PATH"]: "/usr/bin:/bin" },
    timeout: 30_000,
  });
  check(
    answer.status === REFUSED &&
      answer.stderr.includes("channels.json") &&
      answer.stderr.includes(`'${WORKTREE.identifier}'`),
    `the worktree build without its profile refuses, naming channels.json and ${WORKTREE.identifier}`,
  );
  check(
    !existsSync(dataFolder(home, WORKTREE.identifier)),
    "the refused build leaves no data folder",
  );
};

/** `binary` on its own Node's seeded Workspace Home, with the `HOME` both apps share. */
const launchOn = async (node: TestNode, binary: string, home: string) => {
  const seeded = await seedBare(node);
  const app = await launchDesktop(
    { ...node, environment: { ...node.environment, ["HOME"]: home } },
    "hidden",
    binary,
  );
  await app.go(`/preview/w/${seeded.web.home}`);
  return app;
};

/** The running app, then the worktree build beside it, each on its own Node. */
const launchBoth = async (
  home: string,
  nodes: readonly [TestNode, TestNode],
  apps: DesktopApp[],
) => {
  apps.push(await launchOn(nodes[0], BINARY.running, home));
  apps.push(await launchOn(nodes[1], BINARY.worktree, home));
  await pause(SETTLE_MS);
};

const sideBySide = async (
  home: string,
  nodes: readonly [TestNode, TestNode],
) => {
  const apps: DesktopApp[] = [];
  try {
    await launchBoth(home, nodes, apps);
    const [running, worktree] = apps;
    if (running === undefined || worktree === undefined) return;
    check(
      alive(running.pid) && alive(worktree.pid),
      `the worktree build runs next to the running ${RUNNING.identifier}`,
    );
    check(
      existsSync(dataFolder(home, RUNNING.identifier)) &&
        existsSync(dataFolder(home, WORKTREE.identifier)),
      "each app keeps its own data folder",
    );
    check(
      ownNodeOnly(running, ...nodes) &&
        ownNodeOnly(worktree, nodes[1], nodes[0]),
      "each app reaches its own Node alone",
    );
    running.expectBehind();
    worktree.expectBehind();
  } finally {
    await Promise.all(apps.map(async (app) => app.stop()));
  }
};

const main = async () => {
  if (RUNNING.identifier === "" || RUNNING.identifier === WORKTREE.identifier) {
    console.error(
      "Usage: identity.ts --running <identifier of another app> [--build]",
    );
    process.exitCode = 2;
    return;
  }
  if (process.argv.includes("--build")) {
    await buildDesktop(RUNNING, BINARY.running);
    await buildDesktop(WORKTREE, BINARY.worktree);
    return;
  }
  console.info(JSON.stringify({ running: RUNNING, worktree: WORKTREE }));
  const home = await mkdtemp("/tmp/maia-identity-");
  const nodes: [TestNode, TestNode] = [
    await startNode("https://127.0.0.1:9"),
    await startNode("https://127.0.0.1:9"),
  ];
  try {
    refusesWithoutItsProfile(home);
    await sideBySide(home, nodes);
  } finally {
    await Promise.all(nodes.map(async (node) => node.stop()));
    await rm(home, { force: true, recursive: true });
  }
};

await main();
