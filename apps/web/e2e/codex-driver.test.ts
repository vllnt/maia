import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { CODEX_DRIVER_MODELS, CODEX_DRIVER_SOURCE } from "./codex-driver.ts";

/** The JSON lines the stand-in writes back to the given messages. */
const exchange = (messages: readonly object[]): string[] => {
  const directory = mkdtempSync(join(tmpdir(), "codex-driver-"));
  try {
    const script = join(directory, "driver.cjs");
    writeFileSync(script, CODEX_DRIVER_SOURCE);
    const run = spawnSync(process.execPath, [script], {
      encoding: "utf8",
      input: messages.map((message) => `${JSON.stringify(message)}\n`).join(""),
      timeout: 10_000,
    });
    expect(run.status).toBe(0);
    return run.stdout.split("\n").filter((line) => line.trim() !== "");
  } finally {
    rmSync(directory, { force: true, recursive: true });
  }
};

describe("the Codex stand-in", () => {
  it("answers a thread listing with an empty page", () => {
    expect(
      exchange([{ id: 1, method: "thread/list", params: { limit: 50 } }]),
    ).toEqual(['{"id":1,"result":{"data":[],"nextCursor":null}}']);
  });

  it("lists its models with one hidden, as Codex's model/list does", () => {
    const [line = ""] = exchange([{ id: 3, method: "model/list", params: {} }]);
    CODEX_DRIVER_MODELS.forEach((model) => {
      expect(line).toContain(`"hidden":false,"id":`);
      expect(line).toContain(`"model":"${model}"`);
    });
    expect(line).toContain('"hidden":true');
  });

  it("refuses a method it does not know, so no request waits on it", () => {
    expect(exchange([{ id: 2, method: "thread/unknown", params: {} }])).toEqual(
      [
        '{"error":{"code":-32601,"message":"Method not found: thread/unknown"},"id":2}',
      ],
    );
  });

  it("does not answer a reply to a request it never sent", () => {
    expect(exchange([{ id: 3, result: {} }])).toEqual([]);
  });
});
