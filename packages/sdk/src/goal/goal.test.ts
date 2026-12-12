import assert from "node:assert/strict";
import test from "node:test";

import { MAIA_PROTOCOL_VERSION } from "@maiaos/protocol";
import { Effect } from "effect";

import {
  classifyClientError,
  createLocalNodeClient,
  MaiaClientError,
} from "../index.js";

const AT = "2026-11-22T10:00:00.000Z";
const DIGEST = `sha256:${"a".repeat(64)}`;
const TEXT = "Ship the goal slice.";
const NEXT_TEXT = "Ship the goal slice, then the CLI.";
const NONE: unknown = JSON.parse("null");

const goal = {
  budget: NONE,
  digest: DIGEST,
  dod: [],
  revision: "1",
  sessionId: "session_01",
  setAt: AT,
  state: "active",
  text: TEXT,
  version: 1,
} as const;
const receiptOf = (method: string, aggregateRevision: string) =>
  ({
    actorId: "actor_local_user",
    aggregateRevision,
    commandId: "command_01",
    createdAt: AT,
    eventCursor: "7",
    method,
    receiptId: "receipt_01",
    schemaVersion: 1,
    state: "succeeded",
    target: { id: "session_01", type: "session-goal" },
    updatedAt: AT,
  }) as const;

const DOD = [{ run: "pnpm test", text: "Tests pass." }] as const;
const setInput = {
  commandId: "command_01",
  dod: DOD,
  sessionId: "session_01",
  text: TEXT,
} as const;
const dodLines = [{ done: NONE, line: 1, ...DOD[0] }];
const setResult = {
  commandId: "command_01",
  delivery: "new",
  goal: { ...goal, dod: dodLines },
  method: "goal.set",
  receipt: receiptOf("goal.set", "1"),
} as const;
const showResult = {
  goal,
  history: [
    {
      digest: DIGEST,
      dod: DOD,
      setAt: AT,
      setBy: "actor_local_user",
      text: TEXT,
      version: 1,
    },
  ],
  method: "goal.show",
  revision: "1",
  sessionId: "session_01",
} as const;
const updateInput = {
  commandId: "command_01",
  dod: DOD,
  expectedRevision: "1",
  sessionId: "session_01",
  text: NEXT_TEXT,
} as const;
const updateResult = {
  commandId: "command_01",
  delivery: "new",
  expectedRevision: "1",
  goal: { ...goal, dod: dodLines, revision: "2", text: NEXT_TEXT },
  method: "goal.update",
  receipt: receiptOf("goal.update", "2"),
} as const;
const clearInput = {
  commandId: "command_01",
  expectedRevision: "2",
  sessionId: "session_01",
} as const;
const clearResult = {
  commandId: "command_01",
  delivery: "new",
  expectedRevision: "2",
  method: "goal.clear",
  receipt: receiptOf("goal.clear", "3"),
  revision: "3",
  sessionId: "session_01",
} as const;

const EVIDENCE = "commit 1a2b3c4";
const dodGoal = {
  ...goal,
  dod: [{ done: NONE, line: 1, text: "Tests pass." }],
} as const;
const markInput = {
  commandId: "command_01",
  evidence: EVIDENCE,
  expectedRevision: "1",
  line: 1,
  sessionId: "session_01",
} as const;
const markResult = {
  commandId: "command_01",
  delivery: "new",
  expectedRevision: "1",
  goal: {
    ...dodGoal,
    dod: [
      {
        done: { at: AT, by: "actor_local_user", evidence: EVIDENCE },
        line: 1,
        text: "Tests pass.",
      },
    ],
    revision: "2",
  },
  method: "goal.mark",
  receipt: receiptOf("goal.mark", "2"),
} as const;
const transitionInput = {
  commandId: "command_01",
  expectedRevision: "2",
  sessionId: "session_01",
  state: "done",
} as const;
const transitionResult = {
  commandId: "command_01",
  delivery: "new",
  expectedRevision: "2",
  goal: { ...markResult.goal, revision: "3", state: "done" },
  method: "goal.transition",
  receipt: receiptOf("goal.transition", "3"),
} as const;

const clientFor = (result: unknown, seen: unknown[] = []) =>
  createLocalNodeClient({
    request: (envelope) => {
      seen.push(envelope.payload);
      return Effect.runPromise(
        Effect.succeed({
          correlationId: envelope.messageId,
          kind: "response" as const,
          messageId: "response_01",
          payload: { ok: true as const, result },
          protocolVersion: MAIA_PROTOCOL_VERSION,
        }),
      );
    },
  });
const refusedWith = (code: string, retryable: boolean) =>
  createLocalNodeClient({
    request: (envelope) =>
      Effect.runPromise(
        Effect.succeed({
          correlationId: envelope.messageId,
          kind: "response" as const,
          messageId: "response_01",
          payload: {
            error: { code, message: "Refused.", retryable },
            ok: false as const,
          },
          protocolVersion: MAIA_PROTOCOL_VERSION,
        }),
      ),
  });
const options = { messageId: "request_01" };
const failsWith = (code: string) => (error: unknown) =>
  error instanceof MaiaClientError && error.code === code;

void test("Goal SDK maps its set, show, update and clear operations to their methods and parameters losslessly", async () => {
  const seen: unknown[] = [];
  assert.deepEqual(
    await clientFor(setResult, seen).setGoal(setInput, options),
    setResult,
  );
  assert.deepEqual(
    await clientFor(showResult, seen).showGoal(
      { history: 1, sessionId: "session_01" },
      options,
    ),
    showResult,
  );
  assert.deepEqual(
    await clientFor(updateResult, seen).updateGoal(updateInput, options),
    updateResult,
  );
  assert.deepEqual(
    await clientFor(clearResult, seen).clearGoal(clearInput, options),
    clearResult,
  );
  assert.deepEqual(seen, [
    { method: "goal.set", parameters: setInput },
    {
      method: "goal.show",
      parameters: { history: 1, sessionId: "session_01" },
    },
    { method: "goal.update", parameters: updateInput },
    { method: "goal.clear", parameters: clearInput },
  ]);
});

void test("an update of the definition of done alone keeps the text it answers", async () => {
  const { text: _text, ...dodOnly } = updateInput;
  const kept = { ...updateResult, goal: { ...updateResult.goal, text: TEXT } };
  assert.deepEqual(await clientFor(kept).updateGoal(dodOnly, options), kept);
});

void test("show decodes a cleared goal and a Session that never had one", async () => {
  const cleared = {
    goal: NONE,
    method: "goal.show",
    revision: "3",
    sessionId: "session_01",
  };
  assert.deepEqual(
    await clientFor(cleared).showGoal({ sessionId: "session_01" }, options),
    cleared,
  );
  const never = { ...cleared, revision: NONE };
  assert.deepEqual(
    await clientFor(never).showGoal({ sessionId: "session_01" }, options),
    never,
  );
});

void test("a request the schema refuses never leaves the client", async () => {
  const seen: unknown[] = [];
  const client = clientFor(setResult, seen);
  await Promise.all(
    ["", "  \n", "x".repeat(131_073)].map((text) =>
      assert.rejects(
        client.setGoal({ ...setInput, text }, options),
        failsWith("invalid_request"),
      ),
    ),
  );
  await assert.rejects(
    client.updateGoal({ ...updateInput, expectedRevision: "0" }, options),
    failsWith("invalid_request"),
  );
  assert.deepEqual(seen, []);
});

void test("a mutation whose result differs from its request is an unknown outcome", async () => {
  await Promise.all([
    assert.rejects(
      clientFor({ ...setResult, commandId: "command_02" }).setGoal(
        setInput,
        options,
      ),
      failsWith("outcome_unknown"),
    ),
    assert.rejects(
      clientFor({
        ...setResult,
        goal: { ...goal, sessionId: "session_02" },
        receipt: receiptOf("goal.set", "1"),
      }).setGoal(setInput, options),
      failsWith("outcome_unknown"),
    ),
    assert.rejects(
      clientFor({ ...setResult, goal: { ...goal, text: NEXT_TEXT } }).setGoal(
        setInput,
        options,
      ),
      failsWith("outcome_unknown"),
    ),
    assert.rejects(
      clientFor({
        ...updateResult,
        expectedRevision: "2",
        goal: { ...updateResult.goal, revision: "3" },
        receipt: receiptOf("goal.update", "3"),
      }).updateGoal(updateInput, options),
      failsWith("outcome_unknown"),
    ),
    assert.rejects(
      clientFor({
        ...updateResult,
        goal: { ...updateResult.goal, text: TEXT },
      }).updateGoal(updateInput, options),
      failsWith("outcome_unknown"),
    ),
    assert.rejects(
      clientFor({
        ...updateResult,
        goal: { ...updateResult.goal, dod: [{ ...dodLines[0], run: "true" }] },
      }).updateGoal(updateInput, options),
      failsWith("outcome_unknown"),
    ),
    assert.rejects(
      clientFor({ ...clearResult, sessionId: "session_02" }).clearGoal(
        clearInput,
        options,
      ),
      failsWith("outcome_unknown"),
    ),
    assert.rejects(
      clientFor({
        ...clearResult,
        expectedRevision: "3",
        receipt: receiptOf("goal.clear", "4"),
        revision: "4",
      }).clearGoal(clearInput, options),
      failsWith("outcome_unknown"),
    ),
    assert.rejects(
      clientFor({ ...clearResult, revision: "2" }).clearGoal(
        clearInput,
        options,
      ),
      failsWith("outcome_unknown"),
    ),
  ]);
});

void test("a read that answers another Session is an invalid response", async () => {
  await assert.rejects(
    clientFor(showResult).showGoal({ sessionId: "session_02" }, options),
    failsWith("invalid_response"),
  );
});

void test("listGoals maps to goal.list and refuses a result of another Project, a longer page or another state", async () => {
  const item = {
    budget: NONE,
    dod: { done: 0, total: 1 },
    revision: "1",
    sessionId: "session_01",
    setAt: AT,
    state: "active",
    text: TEXT,
    version: 1,
  };
  const listed = {
    items: [item],
    method: "goal.list",
    projectId: "project_01",
  };
  const seen: unknown[] = [];
  const input = { limit: 1, projectId: "project_01", state: "active" } as const;
  assert.deepEqual(
    await clientFor(listed, seen).listGoals(input, options),
    listed,
  );
  assert.deepEqual(seen, [{ method: "goal.list", parameters: input }]);
  await Promise.all(
    [
      { ...listed, projectId: "project_02" },
      { ...listed, items: [item, { ...item, sessionId: "session_02" }] },
      { ...listed, items: [{ ...item, state: "done" }] },
    ].map((answer) =>
      assert.rejects(
        clientFor(answer).listGoals(input, options),
        failsWith("invalid_response"),
      ),
    ),
  );
});

type RefusingClient = ReturnType<typeof refusedWith>;

void test("a missing Session or goal is resource_not_found, classified not_found", async () => {
  const calls = [
    (client: RefusingClient) =>
      client.showGoal({ sessionId: "session_01" }, options),
    (client: RefusingClient) => client.setGoal(setInput, options),
    (client: RefusingClient) => client.updateGoal(updateInput, options),
    (client: RefusingClient) => client.clearGoal(clearInput, options),
  ];
  await Promise.all(
    calls.map((call) =>
      assert.rejects(
        call(refusedWith("resource_not_found", false)),
        (error: unknown) => {
          assert.ok(error instanceof MaiaClientError);
          assert.equal(error.code, "remote_error");
          assert.equal(error.remoteError?.code, "resource_not_found");
          assert.equal(
            classifyClientError(error, { mutation: false }).kind,
            "not_found",
          );
          return true;
        },
      ),
    ),
  );
});

void test("a goal already set or a stale revision is storage_conflict, classified conflict", async () => {
  const calls = [
    (client: RefusingClient) => client.setGoal(setInput, options),
    (client: RefusingClient) => client.updateGoal(updateInput, options),
    (client: RefusingClient) => client.clearGoal(clearInput, options),
    (client: RefusingClient) => client.markGoal(markInput, options),
    (client: RefusingClient) => client.transitionGoal(transitionInput, options),
  ];
  await Promise.all(
    calls.map((call) =>
      assert.rejects(
        call(refusedWith("storage_conflict", true)),
        (error: unknown) => {
          assert.ok(error instanceof MaiaClientError);
          assert.equal(error.code, "remote_error");
          assert.equal(error.remoteError?.code, "storage_conflict");
          assert.equal(error.remoteError?.retryable, true);
          assert.equal(
            classifyClientError(error, { mutation: true }).kind,
            "conflict",
          );
          return true;
        },
      ),
    ),
  );
});

void test("mark and transition map to their methods and check the line and state they answer", async () => {
  const seen: unknown[] = [];
  assert.deepEqual(
    await clientFor(markResult, seen).markGoal(markInput, options),
    markResult,
  );
  assert.deepEqual(
    await clientFor(transitionResult, seen).transitionGoal(
      transitionInput,
      options,
    ),
    transitionResult,
  );
  assert.deepEqual(seen, [
    { method: "goal.mark", parameters: markInput },
    { method: "goal.transition", parameters: transitionInput },
  ]);
  await Promise.all([
    assert.rejects(
      clientFor(markResult).markGoal(
        { ...markInput, evidence: "commit 9999999" },
        options,
      ),
      failsWith("outcome_unknown"),
    ),
    assert.rejects(
      clientFor({
        ...markResult,
        goal: { ...dodGoal, revision: "2" },
      }).markGoal(markInput, options),
      failsWith("outcome_unknown"),
    ),
    assert.rejects(
      clientFor(transitionResult).transitionGoal(
        { ...transitionInput, state: "failed" },
        options,
      ),
      failsWith("outcome_unknown"),
    ),
    assert.rejects(
      clientFor({ ...setResult, goal: dodGoal }).setGoal(setInput, options),
      failsWith("outcome_unknown"),
    ),
  ]);
});

void test("a mark without evidence or a move to budget never leaves the client", async () => {
  const seen: unknown[] = [];
  const client = clientFor(markResult, seen);
  await Promise.all([
    assert.rejects(
      client.markGoal({ ...markInput, evidence: "" }, options),
      failsWith("invalid_request"),
    ),
    assert.rejects(
      client.markGoal({ ...markInput, line: 0 }, options),
      failsWith("invalid_request"),
    ),
    assert.rejects(
      client.transitionGoal(
        { ...transitionInput, state: "budget" as never },
        options,
      ),
      failsWith("invalid_request"),
    ),
  ]);
  assert.deepEqual(seen, []);
});

const pauseChange = {
  commandId: "command_01",
  expectedRevision: "1",
  sessionId: "session_01",
} as const;
const pauseTurns = [{ sessionId: "session_02", turnId: "turn_01" }] as const;
const pausePreview = {
  ...pauseChange,
  goal,
  inputDigest: "a".repeat(64),
  method: "session.pause.preview",
  proof: "B".repeat(43),
  turns: pauseTurns,
  validUntil: AT,
} as const;
const pauseConfirmation = {
  ...pauseChange,
  inputDigest: pausePreview.inputDigest,
  proof: pausePreview.proof,
  validUntil: AT,
} as const;
const paused = {
  commandId: "command_01",
  delivery: "new",
  expectedRevision: "1",
  goal: { ...goal, pausedBy: "command_01", revision: "2", state: "paused" },
  interrupted: pauseTurns,
  method: "session.pause.confirm",
  receipt: receiptOf("session.pause.confirm", "2"),
} as const;

void test("a pause previews the goal and its turns, then confirms it under a receipt for that Session's goal", async () => {
  const seen: unknown[] = [];
  assert.deepEqual(
    await clientFor(pausePreview, seen).previewSessionPause(
      pauseChange,
      options,
    ),
    pausePreview,
  );
  assert.deepEqual(
    await clientFor(paused, seen).confirmSessionPause(
      pauseConfirmation,
      options,
    ),
    paused,
  );
  assert.deepEqual(seen, [
    { method: "session.pause.preview", parameters: pauseChange },
    { method: "session.pause.confirm", parameters: pauseConfirmation },
  ]);
  await assert.rejects(
    clientFor(pausePreview).previewSessionPause(
      { ...pauseChange, expectedRevision: "2" },
      options,
    ),
    failsWith("invalid_response"),
  );
});

void test("a pause whose receipt names another command, Session or revision is an unknown outcome", async () => {
  await Promise.all(
    [
      { ...pauseConfirmation, sessionId: "session_other" },
      { ...pauseConfirmation, commandId: "command_02" },
      { ...pauseConfirmation, expectedRevision: "3" },
    ].map((confirmation) =>
      assert.rejects(
        clientFor(paused).confirmSessionPause(confirmation, options),
        failsWith("outcome_unknown"),
      ),
    ),
  );
});

void test("a pause confirmation without its sealed proof never leaves the client", async () => {
  const seen: unknown[] = [];
  await assert.rejects(
    clientFor(paused, seen).confirmSessionPause(
      { ...pauseConfirmation, proof: "short" },
      options,
    ),
    failsWith("invalid_request"),
  );
  assert.deepEqual(seen, []);
});
