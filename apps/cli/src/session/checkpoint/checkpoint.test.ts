import assert from "node:assert/strict";
import test from "node:test";

import * as Effect from "effect/Effect";

import type { CliDependencies } from "../../index.js";
import { makeTestCli } from "../../testing/cli.js";
import {
  absentNodeConnector,
  exactReference,
  NO_REMOTE_NODES,
  type ScriptedAnswer,
  scriptedCall,
  scriptedDependencies,
} from "../../testing/scripted-node.js";

const at = "2026-12-16T10:00:00.000Z";
const COMMIT = "a".repeat(40);
const TREE = "b".repeat(40);
const DIGEST = "d".repeat(64);
const PROOF = "p".repeat(43);
const VALID_UNTIL = "2026-12-16T10:00:30.000Z";
const CHANGED = {
  code: "storage_conflict",
  message:
    "The worktree or the checkpoint changed since the rewind preview: preview it again.",
  retryable: true,
} as const;

const field = (value: unknown, name: string): unknown =>
  Reflect.get(new Object(value), name);

const listOf = (parameters: unknown) => ({
  checkpoints: [
    {
      createdAt: at,
      id: "1",
      kind: "turn",
      revision: COMMIT,
      turnId: "turn_1",
    },
    { createdAt: at, id: "2", kind: "rewind", revision: COMMIT },
  ],
  method: "session.checkpoint.list",
  sessionId: field(parameters, "sessionId"),
});

/** The preview a Node answers: one file rewritten, one removed, one holding uncommitted work. */
const previewOf = (parameters: unknown) => ({
  changes: [
    { change: "modified", path: "README.md" },
    { change: "deleted", path: "draft.txt" },
  ],
  checkpointId: field(parameters, "checkpointId"),
  checkpointRevision: COMMIT,
  commandId: field(parameters, "commandId"),
  expectedRevision: "4",
  inputDigest: DIGEST,
  method: "session.checkpoint.rewind.preview",
  proof: PROOF,
  sessionId: field(parameters, "sessionId"),
  totalChanges: 2,
  unsaved: ["README.md"],
  validUntil: VALID_UNTIL,
  worktreeTree: TREE,
});

const rewoundBy = (parameters: unknown) => {
  const commandId = String(field(parameters, "commandId"));
  const sessionId = String(field(parameters, "sessionId"));
  return {
    checkpointId: field(parameters, "checkpointId"),
    delivery: "new",
    kept: "3",
    method: "session.checkpoint.rewind.confirm",
    receipt: {
      actorId: "actor_local_user",
      aggregateRevision: "1",
      commandId,
      createdAt: at,
      eventCursor: "9",
      method: "session.checkpoint.rewind.confirm",
      receiptId: `receipt_${commandId}`,
      schemaVersion: 1,
      state: "succeeded",
      target: { id: sessionId, type: "session" },
      updatedAt: at,
    },
    sessionId,
  };
};

const answerFor = (method: string, parameters: unknown): unknown => {
  if (method === "session.checkpoint.list") return listOf(parameters);
  return method.endsWith("preview")
    ? previewOf(parameters)
    : rewoundBy(parameters);
};

type Script = {
  readonly input?: string;
  readonly prompt?: string;
  readonly refuse?: true;
};

const run = async (argv: readonly string[], script: Script = {}) => {
  const log: (readonly [string, unknown])[] = [];
  const stdout: string[] = [];
  const stderr: string[] = [];
  const overrides: Partial<CliDependencies> = {
    ...NO_REMOTE_NODES,
    call: scriptedCall((payload): ScriptedAnswer => {
      const exact = exactReference(payload);
      if (exact !== undefined) return exact;
      const method = String(field(payload, "method"));
      const parameters = field(payload, "parameters");
      log.push([method, parameters]);
      if (script.refuse === true && method.endsWith("confirm"))
        return { error: CHANGED, ok: false };
      return { ok: true, result: answerFor(method, parameters) };
    }),
  };
  const code = await makeTestCli(
    scriptedDependencies(absentNodeConnector, overrides),
  )(argv, "0.0.0", {
    ...(script.prompt === undefined
      ? {}
      : { interactive: true, prompt: () => Effect.succeed(script.prompt) }),
    stderr: (text) => stderr.push(text),
    stdin: () => Effect.succeed(script.input ?? ""),
    stdout: (text) => stdout.push(text),
  });
  return { code, log, stderr: stderr.join(""), stdout: stdout.join("") };
};

const REWIND = [
  "session",
  "checkpoint",
  "restore",
  "1",
  "--session",
  "session_1",
  "--command-id",
  "rewind_1",
];
const methods = (log: readonly (readonly [string, unknown])[]) =>
  log.map(([method]) => method);

const previewed = async () => {
  const { stdout } = await run(["--json", ...REWIND, "--dry-run"]);
  return stdout;
};

void test("session checkpoint list shows each checkpoint with its kind and turn", async () => {
  const text = await run([
    "session",
    "checkpoint",
    "list",
    "--session",
    "session_1",
  ]);
  assert.equal(text.code, 0);
  assert.deepEqual(text.log, [
    ["session.checkpoint.list", { sessionId: "session_1" }],
  ]);
  assert.match(text.stdout, /^1\tturn\t\S+\tturn_1$/mu);
  assert.match(text.stdout, /^2\trewind\t\S+\t-$/mu);
  const json = await run([
    "--json",
    "session",
    "checkpoint",
    "list",
    "--session",
    "session_1",
  ]);
  assert.deepEqual(JSON.parse(json.stdout).result, {
    command: "session.checkpoint.list",
    result: listOf({ sessionId: "session_1" }),
  });
});

void test("session checkpoint restore --dry-run lists the changed and uncommitted files, sends nothing else and keeps the proof out of text", async () => {
  const text = await run([...REWIND, "--dry-run"]);
  assert.equal(text.code, 0);
  assert.deepEqual(text.log, [
    [
      "session.checkpoint.rewind.preview",
      { checkpointId: "1", commandId: "rewind_1", sessionId: "session_1" },
    ],
  ]);
  assert.match(text.stdout, /^File README\.md: +modified$/mu);
  assert.match(text.stdout, /^File draft\.txt: +deleted$/mu);
  assert.match(text.stdout, /^Uncommitted: +README\.md$/mu);
  assert.equal(text.stdout.includes(PROOF), false);
});

void test("a piped preview confirms the exact checkpoint, tree and revision it showed and reports the kept checkpoint", async () => {
  const confirmed = await run(
    ["--json", "session", "checkpoint", "restore", "--confirm-stdin"],
    { input: await previewed() },
  );
  assert.equal(confirmed.code, 0);
  assert.deepEqual(confirmed.log, [
    [
      "session.checkpoint.rewind.confirm",
      {
        checkpointId: "1",
        checkpointRevision: COMMIT,
        commandId: "rewind_1",
        expectedRevision: "4",
        inputDigest: DIGEST,
        proof: PROOF,
        sessionId: "session_1",
        validUntil: VALID_UNTIL,
        worktreeTree: TREE,
      },
    ],
  ]);
  const { result } = JSON.parse(confirmed.stdout).result;
  assert.equal(result.kept, "3");
  assert.equal(result.receipt.receiptId, "receipt_rewind_1");
});

void test("a person at a terminal confirms with y; any other answer rewinds nothing", async () => {
  const yes = await run(REWIND, { prompt: "y" });
  assert.equal(yes.code, 0);
  assert.match(yes.stderr, /^File README\.md: +modified$/mu);
  assert.deepEqual(methods(yes.log), [
    "session.checkpoint.rewind.preview",
    "session.checkpoint.rewind.confirm",
  ]);
  assert.match(yes.stdout, /^Kept as: +3$/mu);
  const no = await run(REWIND, { prompt: "n" });
  assert.equal(no.code, 1);
  assert.deepEqual(methods(no.log), ["session.checkpoint.rewind.preview"]);
});

void test("a refused confirmation names the reason and reports no receipt", async () => {
  const refused = await run(
    ["session", "checkpoint", "restore", "--confirm-stdin"],
    { input: await previewed(), refuse: true },
  );
  assert.notEqual(refused.code, 0);
  assert.match(refused.stderr, /changed since the rewind preview/u);
  assert.doesNotMatch(refused.stdout, /Receipt/u);
});

void test("session checkpoint refuses bad input before any request", async () => {
  const runs = await Promise.all([
    run(["session", "checkpoint", "list", "session_1"]),
    run([
      "session",
      "checkpoint",
      "restore",
      "--session",
      "session_1",
      "--dry-run",
    ]),
    run(["session", "checkpoint", "restore", "1", "--dry-run"]),
    run([...REWIND, "--dry-run", "--confirm-stdin"]),
    run(["session", "checkpoint", "restore", "1", "--confirm-stdin"], {
      input: await previewed(),
    }),
  ]);
  runs.forEach(({ code, log }) => {
    assert.notEqual(code, 0);
    assert.deepEqual(log, []);
  });
});
