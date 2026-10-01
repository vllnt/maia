import assert from "node:assert/strict";
import test from "node:test";

import { type CliDependencies, type CliIo, makeCli } from "../index.js";

const lifecycleResult = (method: "session.resume" | "session.stop") => ({
  delivery: "new",
  method,
  receipt: {
    actorId: "actor_local_user",
    aggregateRevision: "8",
    commandId: "command_lifecycle",
    createdAt: "2026-09-30T08:00:00.000Z",
    eventCursor: "40",
    method,
    receiptId: "receipt_lifecycle",
    targetId: "session_a",
    targetType: "session",
  },
  session: {
    id: "session_a",
    revision: "8",
    state: method === "session.stop" ? "stopped" : "recovering",
  },
});

const run = async (argv: readonly string[]) => {
  const calls: (readonly [string, unknown])[] = [];
  const output: string[] = [];
  const dependencies = {
    resumeSession: (input: unknown) => {
      calls.push(["resume", input]);
      return Promise.resolve({
        ok: true as const,
        value: lifecycleResult("session.resume"),
      });
    },
    stopSession: (input: unknown) => {
      calls.push(["stop", input]);
      return Promise.resolve({
        ok: true as const,
        value: lifecycleResult("session.stop"),
      });
    },
  } as unknown as CliDependencies;
  const io: CliIo = {
    stderr: (text) => output.push(text),
    stdout: (text) => output.push(text),
  };
  const code = await makeCli(dependencies)(argv, "0.0.0", io);
  return { calls, code, output: output.join("") };
};

void test("session stop and resume send the exact compare-and-set input", async () => {
  const stopped = await run([
    "session",
    "stop",
    "session_a",
    "--expected-revision",
    "7",
    "--command-id",
    "command_stop",
  ]);
  const resumed = await run([
    "--json",
    "session",
    "resume",
    "session_a",
    "--expected-revision",
    "8",
  ]);
  assert.equal(stopped.code, 0);
  assert.deepEqual(stopped.calls, [
    [
      "stop",
      {
        commandId: "command_stop",
        expectedRevision: "7",
        sessionId: "session_a",
      },
    ],
  ]);
  assert.equal(stopped.output, "session_a\tstopped\t8\n");
  assert.equal(resumed.code, 0);
  assert.deepEqual(resumed.calls, [
    ["resume", { expectedRevision: "8", sessionId: "session_a" }],
  ]);
  assert.deepEqual(JSON.parse(resumed.output).result, {
    command: "session.resume",
    result: {
      delivery: "new",
      receipt: lifecycleResult("session.resume").receipt,
      revision: "8",
      sessionId: "session_a",
      state: "recovering",
    },
  });
});

void test("session stop and resume require a Session and its revision", async () => {
  const results = await Promise.all([
    run(["session", "stop", "session_a"]),
    run(["session", "resume", "--expected-revision", "3"]),
  ]);
  assert.deepEqual(
    results.map((result) => [result.code, result.calls.length]),
    [
      [64, 0],
      [64, 0],
    ],
  );
});
