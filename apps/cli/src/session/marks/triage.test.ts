import assert from "node:assert/strict";
import test from "node:test";

import type { CliDependencies } from "../../index.js";
import { makeTestCli } from "../../testing/cli.js";
import {
  exactReference,
  type ScriptedAnswer,
  scriptedSessionMarks,
} from "../../testing/scripted-node.js";

const at = "2026-12-08T12:00:00.000Z";
const until = "2026-12-08T13:00:00.000Z";

const resultOf = (method: string, triage: object) => ({
  delivery: "new",
  method,
  receipt: {
    actorId: "actor_local_user",
    aggregateRevision: "1",
    commandId: "command_triage",
    createdAt: at,
    eventCursor: "9",
    method,
    receiptId: "receipt_triage",
    schemaVersion: 1,
    state: "succeeded",
    target: { id: "session_1", type: "session" },
    updatedAt: at,
  },
  triage: { sessionId: "session_1", ...triage },
});

/** The answer with its receipt under the request's command ID, as the Node gives it. */
const answerFor = (
  payload: unknown,
  answer: ScriptedAnswer,
): ScriptedAnswer => {
  const { commandId } = (payload as { parameters: { commandId: string } })
    .parameters;
  if (!answer.ok) return answer;
  const result = answer.result as { receipt: object };
  return {
    ok: true,
    result: { ...result, receipt: { ...result.receipt, commandId } },
  };
};

const run = async (argv: readonly string[], answer: ScriptedAnswer) => {
  const seen: unknown[] = [];
  const output: string[] = [];
  const node = scriptedSessionMarks((payload) => {
    const exact = exactReference(payload);
    if (exact !== undefined) return exact;
    seen.push(payload);
    return answerFor(payload, answer);
  });
  const code = await makeTestCli(node as CliDependencies)(argv, "0.0.0", {
    stderr: (text) => output.push(text),
    stdout: (text) => output.push(text),
  });
  return { code, output: output.join(""), seen };
};

void test("session read marks the Session read and prints its triage", async () => {
  const result = resultOf("session.read.mark", { unread: false });
  const argv = ["session", "read", "session_1", "--command-id", "command_r"];
  const json = await run(["--json", ...argv], { ok: true, result });
  assert.equal(json.code, 0);
  assert.deepEqual(json.seen, [
    {
      method: "session.read.mark",
      parameters: { commandId: "command_r", sessionId: "session_1" },
    },
  ]);
  assert.deepEqual(JSON.parse(json.output).result, {
    command: "session.read.mark",
    result: {
      delivery: "new",
      receipt: { ...result.receipt, commandId: "command_r" },
      sessionId: "session_1",
      unread: false,
    },
  });
  const text = await run(argv, { ok: true, result });
  assert.equal(text.output, "session_1\tawake\tread\n");
});

void test("session snooze sends an exact time as given and prints until when", async () => {
  const result = resultOf("session.snooze.set", {
    snoozedUntil: until,
    unread: true,
  });
  const text = await run(
    ["session", "snooze", "session_1", "--until", until, "--command-id", "c"],
    { ok: true, result },
  );
  assert.equal(text.code, 0);
  assert.deepEqual(text.seen, [
    {
      method: "session.snooze.set",
      parameters: { commandId: "c", sessionId: "session_1", until },
    },
  ]);
  assert.equal(text.output, `session_1\tsnoozed until ${until}\tunread\n`);
});

void test("session snooze turns a duration into a time from now", async () => {
  const result = resultOf("session.snooze.set", {
    snoozedUntil: until,
    unread: false,
  });
  const before = Date.now();
  const sent = await run(["session", "snooze", "session_1", "--until", "2h"], {
    ok: true,
    result,
  });
  assert.equal(sent.code, 0);
  const [payload] = sent.seen as {
    parameters: { until: string };
  }[];
  const offset = Date.parse(payload?.parameters.until ?? "") - before;
  assert.ok(offset >= 2 * 3_600_000 && offset < 2 * 3_600_000 + 60_000);
});

void test("session snooze needs a time, and a duration of at most 30 days", async () => {
  const answer = {
    ok: true,
    result: resultOf("session.snooze.set", {
      snoozedUntil: until,
      unread: false,
    }),
  } as const;
  const missing = await run(["session", "snooze", "session_1"], answer);
  assert.notEqual(missing.code, 0);
  assert.match(missing.output, /--until/u);
  const tooLong = await run(
    ["session", "snooze", "session_1", "--until", "721h"],
    answer,
  );
  assert.notEqual(tooLong.code, 0);
  assert.deepEqual([...missing.seen, ...tooLong.seen], []);
});

void test("session unsnooze ends the snooze", async () => {
  const result = resultOf("session.snooze.clear", { unread: true });
  const text = await run(["session", "unsnooze", "session_1"], {
    ok: true,
    result,
  });
  assert.equal(text.code, 0);
  assert.equal(
    (text.seen[0] as undefined | { method: string })?.method,
    "session.snooze.clear",
  );
  assert.equal(text.output, "session_1\tawake\tunread\n");
});
