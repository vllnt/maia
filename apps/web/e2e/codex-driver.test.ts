import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { CODEX_DRIVER_SOURCE } from "./codex-driver.ts";

/** Runs the stand-in with `cli` and the given messages on standard input. */
const runDriver = (
  messages: readonly object[],
  cli: readonly string[] = [],
) => {
  const directory = mkdtempSync(join(tmpdir(), "codex-driver-"));
  try {
    const script = join(directory, "driver.cjs");
    writeFileSync(script, CODEX_DRIVER_SOURCE);
    return spawnSync(process.execPath, [script, ...cli], {
      encoding: "utf8",
      input: messages.map((message) => `${JSON.stringify(message)}\n`).join(""),
      timeout: 10_000,
    });
  } finally {
    rmSync(directory, { force: true, recursive: true });
  }
};

/** The JSON lines the stand-in writes back to the given messages. */
const exchange = (messages: readonly object[]): string[] => {
  const run = runDriver(messages);
  expect(run.status).toBe(0);
  return run.stdout.split("\n").filter((line) => line.trim() !== "");
};

describe("the Codex stand-in", () => {
  it("answers a thread listing with an empty page", () => {
    expect(
      exchange([{ id: 1, method: "thread/list", params: { limit: 50 } }]),
    ).toEqual(['{"id":1,"result":{"data":[],"nextCursor":null}}']);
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

  it("answers the version and sign-in probes of maia setup", () => {
    expect(runDriver([], ["--version"])).toMatchObject({
      status: 0,
      stdout: "codex-cli 0.153.4\n",
    });
    expect(runDriver([], ["login", "status"])).toMatchObject({
      status: 0,
      stdout: "Logged in using ChatGPT\n",
    });
  });

  it("exits 2 at once on a subcommand it does not have", () => {
    expect(runDriver([], ["debug", "prompt-input"])).toMatchObject({
      status: 2,
      stdout: "",
    });
  });

  it("opens a host-authority thread with the posture it was asked for", () => {
    const [line] = exchange([
      {
        id: 4,
        method: "thread/start",
        params: { approvalPolicy: "on-request", sandbox: "danger-full-access" },
      },
    ]);
    expect(JSON.parse(line ?? "")).toMatchObject({
      result: {
        approvalPolicy: "on-request",
        sandbox: { type: "dangerFullAccess" },
      },
    });
  });
});
