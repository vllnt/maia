import { spawnSync } from "node:child_process";
import process from "node:process";
import { fileURLToPath, URL } from "node:url";

import { describe, expect, it } from "vitest";

import { answerTo } from "./harness-worker-stand-in.mjs";

const script = fileURLToPath(
  new URL("harness-worker-stand-in.mjs", import.meta.url),
);

/**
 * The answer to one message, as the text the stand-in writes.
 * @param {Readonly<Record<string, unknown>>} message
 */
const answered = (message) =>
  answerTo(JSON.stringify({ jsonrpc: "2.0", ...message })) ?? "";

const HANDSHAKE = {
  id: 1,
  method: "initialize",
  params: { protocolVersion: "2025-03-26" },
};

describe("the worker stand-in of a recording", () => {
  it("answers the handshake in the protocol version it was asked for", () => {
    expect(JSON.parse(answered(HANDSHAKE))).toEqual({
      id: 1,
      jsonrpc: "2.0",
      result: {
        capabilities: { tools: {} },
        protocolVersion: "2025-03-26",
        serverInfo: { name: "maia-worker-stand-in", version: "0.0.0" },
      },
    });
  });

  it("lists no tool, so a recording calls none", () => {
    expect(JSON.parse(answered({ id: 2, method: "tools/list" }))).toEqual({
      id: 2,
      jsonrpc: "2.0",
      result: { tools: [] },
    });
  });

  it("answers nothing to a notification, and refuses a method it does not know", () => {
    expect(answered({ method: "notifications/initialized" })).toBe("");
    expect(JSON.parse(answered({ id: 3, method: "tools/call" }))).toEqual({
      error: { code: -32_601, message: "Method not found" },
      id: 3,
      jsonrpc: "2.0",
    });
  });
});

describe("the worker stand-in as a process", () => {
  it("serves its input line by line and ends with it", () => {
    const served = spawnSync(process.execPath, [script, "--serve"], {
      encoding: "utf8",
      input: `${JSON.stringify({ id: 1, method: "ping" })}\n\n${JSON.stringify({ id: 2, method: "tools/list" })}\n`,
      timeout: 30_000,
    });
    expect(served.status).toBe(0);
    expect(
      JSON.parse(`[${served.stdout.trim().split("\n").join(",")}]`),
    ).toEqual([
      { id: 1, jsonrpc: "2.0", result: {} },
      { id: 2, jsonrpc: "2.0", result: { tools: [] } },
    ]);
  });
});
