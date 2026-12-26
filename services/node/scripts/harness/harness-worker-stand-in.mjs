import process from "node:process";
import { createInterface } from "node:readline";

/**
 * Stands in for `maia mcp --worker` while the recorder records a harness
 * fixture (H3). No Node stands behind a recording, so the worker server a vendor CLI starts
 * for a Session that may write answers the MCP handshake and lists no tool.
 * It reads no file, opens no connection and holds no credential. A replay
 * never runs it: a replay starts no process.
 */

/** @type {Readonly<Record<string, (parameters: unknown) => unknown>>} */
const ANSWERS = {
  initialize: (parameters) => ({
    capabilities: { tools: {} },
    protocolVersion:
      typeof parameters === "object" &&
      parameters !== null &&
      "protocolVersion" in parameters
        ? parameters.protocolVersion
        : "2025-06-18",
    serverInfo: { name: "maia-worker-stand-in", version: "0.0.0" },
  }),
  ping: () => ({}),
  ["tools/list"]: () => ({ tools: [] }),
};

/**
 * The answer to one JSON-RPC line, or nothing for a notification.
 * @param {string} line
 */
export const answerTo = (line) => {
  const { id, method, params } = /** @type {Record<string, unknown>} */ (
    JSON.parse(line)
  );
  if (id === undefined) return;
  const answer = ANSWERS[String(method)];
  return JSON.stringify(
    answer === undefined
      ? {
          error: { code: -32_601, message: "Method not found" },
          id,
          jsonrpc: "2.0",
        }
      : { id, jsonrpc: "2.0", result: answer(params) },
  );
};

if (process.argv.includes("--serve"))
  createInterface({ input: process.stdin }).on("line", (line) => {
    const answer = line.trim() === "" ? undefined : answerTo(line);
    if (answer !== undefined) process.stdout.write(`${answer}\n`);
  });
