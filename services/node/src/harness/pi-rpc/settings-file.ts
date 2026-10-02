import { chmod, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { Effect } from "effect";

import { type PiRpcFailure, piRpcFailure } from "./contract/index.js";

/**
 * Pi's own settings for a Node-launched RPC session.
 *
 * - Pi 0.86 and later warm the prompt cache with extra provider requests
 *   while a long response runs; the Node relays no such requests, so warming
 *   stays off.
 * - Pi 1.0's CLI registers built-in codemode, llama.cpp, MCP and tool-search
 *   extensions. The launch passes `--no-extensions`, which skips them. Each
 *   is also disabled by name here, which holds while the project stays
 *   untrusted (a trusted project's settings could enable one again); the
 *   launch's `--no-approve` keeps it untrusted.
 */
const piRpcSettings = {
  cacheWarming: "off",
  extensions: [
    "-builtin:codemode",
    "-builtin:llama.cpp",
    "-builtin:mcp",
    "-builtin:tool-search",
  ],
} as const;

const settingsFailure = (): PiRpcFailure =>
  piRpcFailure(
    "invalid_request",
    "The node-private Pi RPC settings file could not be written.",
  );

/** Writes `settings.json` into the node-private Pi agent directory. */
export const writePiRpcSettingsFile = (
  agentDirectory: string,
): Effect.Effect<void, PiRpcFailure> =>
  Effect.tryPromise({
    catch: () => settingsFailure(),
    try: async () => {
      const settingsPath = join(agentDirectory, "settings.json");
      await writeFile(settingsPath, `${JSON.stringify(piRpcSettings)}\n`, {
        mode: 0o600,
      });
      await chmod(settingsPath, 0o600);
    },
  });
