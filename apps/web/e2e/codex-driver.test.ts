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

/** A turn input of one text part. */
const text = (words: string) => [{ text: words, type: "text" }];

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

  it("holds a Hold: turn until a steer ends it with the steer's words", () => {
    const lines = exchange([
      {
        id: 4,
        method: "turn/start",
        params: { input: text("Hold: long task"), threadId: "thread_hold" },
      },
      {
        id: 5,
        method: "turn/steer",
        params: {
          expectedTurnId: "turn_0001",
          input: text("change of plan"),
          threadId: "thread_hold",
        },
      },
    ]);
    const settled = lines.filter((line) => line.includes('"turn/completed"'));
    expect(lines).toContain('{"id":5,"result":{"turnId":"turn_0001"}}');
    expect(lines.join("\n")).toContain('"text":"Steered: change of plan"');
    expect(settled).toHaveLength(1);
    expect(settled[0]).toContain('"status":"completed"');
  });

  it("refuses a steer when no turn is held", () => {
    expect(
      exchange([
        { id: 6, method: "turn/steer", params: { expectedTurnId: "turn_9" } },
      ]),
    ).toEqual([
      '{"error":{"code":-32600,"message":"No running turn to steer."},"id":6}',
    ]);
  });
});
