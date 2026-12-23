import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { type Front, startFront } from "../../scripts/front/front.ts";
import { webPorts } from "../../scripts/front/ports.ts";
import { CODEX_DRIVER_SOURCE } from "../codex/codex-driver.ts";
import type { ProjectKey } from "../flows/fixture.ts";
import { appendRunLog } from "../relay-tap/run-log.ts";
import { seedBare, type Seeded, seedNode } from "../seed/seed.ts";

import {
  type NodeOptions,
  pairingLink,
  startNode,
  type TestNode,
} from "./node.ts";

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

/**
 * The HTTPS front's origin is a setting of the Node, so the run binds the
 * front on port 0 first, starts and seeds the Node with that origin, then
 * wires the Node's port onto the already-bound front. Keeping the listener
 * bound avoids closing and re-binding a free port across parallel stacks.
 * `appPort` is where the front sends every path but `/panel/`: Next's
 * standalone server by default, or the static host of the export (`e2e/export`).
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

/** The Node contract `openSeededStack` needs: its loopback origin and how to stop it. */
export type StackNode = Pick<TestNode, "origin" | "stop">;

/**
 * Binds the HTTPS front on port 0, starts and seeds the Node against its
 * origin, then enables forwarding to the started Node without releasing the
 * port. Any failure closes both the bound front and the started Node.
 */
export const openSeededStack = async <TNode extends StackNode, TSeeded>(input: {
  readonly fixtures?: boolean;
  readonly nextPort: number;
  readonly seed: (node: TNode) => Promise<TSeeded>;
  readonly startNode: (panelOrigin: string) => Promise<TNode>;
}): Promise<{
  readonly front: Front;
  readonly node: TNode;
  readonly seeded: TSeeded;
}> => {
  const front = await startFront({
    fixtures: input.fixtures ?? false,
    nextPort: input.nextPort,
    onRefusedUpgrade: (answer) => {
      appendRunLog("refused-upgrades.log", answer.replaceAll(/\r?\n/gu, " | "));
    },
    port: 0,
  });
  const opened: { node?: TNode } = {};
  try {
    opened.node = await input.startNode(front.origin);
    const seeded = await input.seed(opened.node);
    front.setNodePort(Number(new URL(opened.node.origin).port));
    return { front, node: opened.node, seeded };
  } catch (error: unknown) {
    await Promise.allSettled([front.close(), opened.node?.stop()]);
    throw error;
  }
};

/**
 * A stack whose Node `seed` fills: the front stays bound from the start and
 * enables forwarding once the seed ends (the list benchmark seeds its own).
 */
export const startSeeded = async <TSeeded>(
  seed: (node: TestNode) => Promise<TSeeded>,
  options?: NodeOptions,
  { fixtures = false, port: nextPort = webPorts().e2e.next }: AppOptions = {},
): Promise<StackOf<TSeeded>> =>
  openSeededStack({
    fixtures,
    nextPort,
    seed,
    startNode: (panelOrigin) => startNode(panelOrigin, options),
  });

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
  stack:
    | undefined
    | {
        readonly front: Pick<Front, "close">;
        readonly node: Pick<TestNode, "stop">;
      },
) => {
  if (stack === undefined) return;
  try {
    await stack.front.close();
  } finally {
    await stack.node.stop();
  }
};

/** A fresh sign-in link for the front, as `maia panel open` prints it. */
export const freshLink = ({ front, node }: Pick<StackView, "front" | "node">) =>
  pairingLink(node, front.origin);

/** A fresh sign-in code: a code works once. */
export const freshCode = async (view: Pick<StackView, "front" | "node">) =>
  new URL(await freshLink(view)).hash.replace("#code=", "");

const SHARED_FILE = fileURLToPath(
  new URL("../../../../.artifacts/playwright/web-stack.json", import.meta.url),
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
