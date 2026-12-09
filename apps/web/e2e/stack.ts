import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { type Front, startFront } from "../scripts/front.ts";
import { webPorts } from "../scripts/ports.ts";

import { CODEX_DRIVER_SOURCE } from "./codex-driver.ts";
import type { ProjectKey } from "./fixture.ts";
import {
  type NodeOptions,
  pairingLink,
  startNode,
  type TestNode,
} from "./node.ts";
import { appendRunLog } from "./run-log.ts";
import { seedBare, type Seeded, seedNode } from "./seed.ts";

/**
 * What a spec reads of a running stack: the front's origin, the test Node's
 * state root and environment (a sign-in link needs both), and the records
 * seeded in it. A shared stack crosses from the runner to the workers as
 * JSON, so it holds no process handle.
 */
export type StackView = {
  readonly front: Pick<Front, "origin">;
  readonly node: Pick<TestNode, "environment" | "origin" | "root">;
  readonly seeded: Seeded;
};

/** A stack this process started, with what its seed made, and what stops it. */
export type StackOf<TSeeded> = {
  readonly front: Front;
  readonly node: TestNode;
  readonly seeded: TSeeded;
};

/** A stack this process started: the view plus what stops it. */
export type Stack = StackView & StackOf<Seeded>;

/**
 * Where the app lives under the front, the one place a spec builds an app
 * address from. Moving the app to another base or server changes this file
 * alone.
 */
const APP_BASE = "/preview";

/** An address of the app: `appUrl(stack, "/settings")` is `<front>/preview/settings`. */
export const appUrl = ({ front }: Pick<StackView, "front">, path = "") =>
  `${front.origin}${APP_BASE}${path}`;

/** The page a signed-out window signs in on; the code rides in the fragment. */
export const signInUrl = (view: Pick<StackView, "front">, code: string) =>
  `${appUrl(view, "/sign-in")}#code=${code}`;

/** An address inside a Workspace (a container id): `workspaceUrl(stack, home, "/goals")`. */
export const workspaceUrl = (
  view: Pick<StackView, "front">,
  workspace: string,
  path = "",
) => appUrl(view, `/w/${workspace}${path}`);

/** A loopback port no one listens on now. */
const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port =
        typeof address === "object" && address !== null ? address.port : 0;
      server.close(() => {
        resolve(port);
      });
    });
  });

/**
 * The HTTPS front's origin is a setting of the Node, so the run picks the
 * front's port first, starts and seeds the Node, then starts the front. A
 * free port lets other stacks run beside the shared one. `appPort` is
 * where the front sends every path but `/panel/`: Next's standalone server
 * by default, or the static host of the export (`e2e/export`).
 */
export const startStack = async (
  options?: NodeOptions,
  appPort: number = webPorts().e2e.next,
  fixtures = false,
): Promise<Stack> =>
  startSeeded(
    async (node) =>
      seedNode(node, { codex: options?.codexDriver !== undefined }),
    options,
    { fixtures, port: appPort },
  );

/**
 * Where the front sends the app's paths (`port`, Next's standalone server
 * by default) and whether a page's `?mock=` lays a named fixture over the
 * Node (`src/connection/fixtures`).
 */
export type AppOptions = {
  readonly fixtures?: boolean;
  readonly port?: number;
};

/**
 * A stack whose Node `seed` fills: the front starts once the seed ends (the
 * list benchmark seeds its own).
 */
export const startSeeded = async <TSeeded>(
  seed: (node: TestNode) => Promise<TSeeded>,
  options?: NodeOptions,
  { fixtures = false, port: nextPort = webPorts().e2e.next }: AppOptions = {},
): Promise<StackOf<TSeeded>> => {
  const port = await freePort();
  const node = await startNode(`https://127.0.0.1:${String(port)}`, options);
  try {
    const seeded = await seed(node);
    const nodePort = Number(new URL(node.origin).port);
    const front = await startFront({
      fixtures,
      nextPort,
      nodePort,
      onRefusedUpgrade: (answer) => {
        appendRunLog(
          "refused-upgrades.log",
          answer.replaceAll(/\r?\n/gu, " | "),
        );
      },
      port,
    });
    return { front, node, seeded };
  } catch (error: unknown) {
    await node.stop();
    throw error;
  }
};

/**
 * A stack with the Web and Docs Projects alone (`seedBare`), for a spec that
 * changes the Node or a Project: `codex` names the Projects the stand-in
 * Codex runs, and needs `options.codexDriver`.
 */
export const startBareStack = async (
  options: NodeOptions,
  codex: readonly ProjectKey[] = [],
) => startSeeded(async (node) => seedBare(node, codex), options);

export const stopStack = async (
  stack: Pick<Stack, "front" | "node"> | undefined,
) => {
  await stack?.front.close();
  await stack?.node.stop();
};

/** A fresh sign-in link for the front, as `maia panel open` prints it. */
export const freshLink = ({ front, node }: Pick<StackView, "front" | "node">) =>
  pairingLink(node, front.origin);

/** A fresh sign-in code: a code works once. */
export const freshCode = async (view: Pick<StackView, "front" | "node">) =>
  new URL(await freshLink(view)).hash.replace("#code=", "");

const SHARED_FILE = fileURLToPath(
  new URL("../../../.artifacts/playwright/web-stack.json", import.meta.url),
);

/**
 * Starts the one stack the shell specs share, with the stand-in Codex, and
 * writes its view for the workers. Returns what stops it: Playwright's
 * global setup runs this and calls the result at the end of the run. The
 * Next server's stack takes `?mock=` fixtures; the export's static host,
 * `appPort`, takes none, as a served build would.
 */
export const startSharedStack = async (appPort?: number) => {
  const stack = await startStack(
    { codexDriver: CODEX_DRIVER_SOURCE },
    appPort,
    appPort === undefined,
  );
  const view: StackView = {
    front: { origin: stack.front.origin },
    node: {
      environment: stack.node.environment,
      origin: stack.node.origin,
      root: stack.node.root,
    },
    seeded: stack.seeded,
  };
  await mkdir(dirname(SHARED_FILE), { recursive: true });
  await writeFile(SHARED_FILE, JSON.stringify(view));
  return async () => {
    await stopStack(stack);
  };
};

/** The shared stack's view, as global setup wrote it. */
export const sharedStack = async (): Promise<StackView> =>
  JSON.parse(await readFile(join(SHARED_FILE), "utf8")) as StackView;
