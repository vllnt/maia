import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { seedNode } from "./seed/seed.js";
import { startTestNode, type TestNode } from "./test-node.js";

const run = promisify(execFile);

const DIST = fileURLToPath(new URL("../../dist", import.meta.url));
const CLI_BIN = fileURLToPath(
  new URL("../../../../apps/cli/dist/bin/maia.mjs", import.meta.url),
);

/** A seeded test Node that serves the panel's build at `/panel/` itself. */
export type ServedNode = {
  readonly node: TestNode;
  /** Mints one operator pairing through `maia panel open --json` and returns its page. */
  readonly pairingPage: () => Promise<string>;
  readonly stop: () => Promise<void>;
};

const fieldOf = (value: unknown, name: string): unknown =>
  typeof value === "object" && value !== null
    ? Reflect.get(value, name)
    : undefined;

/** The page of the `--json` envelope: `{ ok, result: { command, result: { url } } }`. */
const pageOf = (stdout: string): string => {
  const printed: unknown = JSON.parse(stdout);
  const url = fieldOf(fieldOf(fieldOf(printed, "result"), "result"), "url");
  if (typeof url !== "string")
    throw new Error(`maia panel open printed no page: ${stdout}`);
  return url;
};

/** Runs the built CLI against the test Node, as a person at the terminal does. */
const panelOpen = async (node: TestNode, attempt: number) => {
  const { stdout } = await run(
    process.execPath,
    [
      CLI_BIN,
      "--profile",
      "panel-e2e",
      "--json",
      "panel",
      "open",
      "--command-id",
      `command_panel_open_${String(attempt)}`,
      "--yes",
    ],
    { cwd: node.root, env: { ...node.environment } },
  );
  return pageOf(stdout);
};

/**
 * Starts the built Node with the panel's own build and seeds it. Build both
 * first: `pnpm --filter "@maiaos/node..." build` and
 * `pnpm --filter @maiaos/panel build`.
 */
export const startServedNode = async (): Promise<ServedNode> => {
  const missing = [
    [join(DIST, "index.html"), "pnpm --filter @maiaos/panel build"],
    [CLI_BIN, 'pnpm --filter "@maiaos/node..." build'],
  ].find(([file = ""]) => !existsSync(file));
  if (missing !== undefined)
    throw new Error(
      `${String(missing[0])} is missing. Build it first: ${String(missing[1])}`,
    );
  const node = await startTestNode({ panelDirectory: DIST });
  await seedNode(node.client, node.root).catch(async (error: unknown) => {
    await node.stop();
    throw error;
  });
  let attempts = 0;
  return {
    node,
    pairingPage: () => {
      attempts += 1;
      return panelOpen(node, attempts);
    },
    stop: node.stop,
  };
};
