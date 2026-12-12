import assert from "node:assert/strict";
import test from "node:test";

import { MAIA_PROTOCOL_VERSION } from "@maiaos/protocol";

import { createLocalNodeClient, MaiaClientError } from "../index.js";

const at = "2026-10-03T12:00:00.000Z";
const options = { messageId: "request_01" };
const SOURCE = "session_source";
const NEW = "session_new";

const sessionOf = (id: string) =>
  ({
    createdAt: at,
    id,
    projectId: "project_01",
    revision: "1",
    schemaVersion: 4,
    state: "idle",
    updatedAt: at,
    workspaceId: "workspace_01",
    workspaceRevision: "1",
  }) as const;

const receiptOf = (method: string, commandId: string, target: string) => ({
  actorId: "actor_local_user",
  aggregateRevision: "1",
  commandId,
  createdAt: at,
  eventCursor: "7",
  method,
  receiptId: `receipt_${commandId}`,
  schemaVersion: 1,
  state: "succeeded",
  target: { id: target, type: "session" },
  updatedAt: at,
});

const clientFor = (result: unknown, seen: unknown[] = []) =>
  createLocalNodeClient({
    request: (envelope) => {
      seen.push(envelope.payload);
      return Promise.resolve({
        correlationId: envelope.messageId,
        kind: "response" as const,
        messageId: "response_01",
        payload: { ok: true as const, result },
        protocolVersion: MAIA_PROTOCOL_VERSION,
      });
    },
  });

const hasCode =
  (code: string) =>
  (error: unknown): boolean =>
    error instanceof MaiaClientError && error.code === code;

const binding = {
  expectedRevision: "3",
  inputDigest: "a".repeat(64),
  proof: "B".repeat(43),
  validUntil: at,
} as const;
const forkConfirmation = {
  ...binding,
  commandId: "command_fork",
  sessionId: SOURCE,
  turnId: "turn_02",
} as const;
const target = { connectionId: "connection_02" } as const;
const successorSwitch = {
  ...binding,
  commandId: "command_switch",
  sessionId: SOURCE,
  target,
} as const;
const inPlaceSwitch = { ...successorSwitch, mode: "in-place" } as const;

/** What a Node answers for a successor: the new Session under its create receipt. */
const successorOf = (method: string, commandId: string) => ({
  delivery: "new",
  handoff: "Earlier turns.",
  method,
  path: "context-handoff",
  receipt: receiptOf("session.create", commandId, NEW),
  session: sessionOf(NEW),
  sourceSessionId: SOURCE,
});
const forked = successorOf("session.fork.confirm", "command_fork");
const switched = successorOf("session.switch.confirm", "command_switch");
const switchedInPlace = {
  delivery: "new",
  goalCarried: true,
  method: "session.switch.confirm",
  mode: "in-place",
  path: "context-handoff",
  receipt: receiptOf("session.switch.confirm", "command_switch", SOURCE),
  session: sessionOf(SOURCE),
  sourceSessionId: SOURCE,
} as const;

type Answer = Record<string, unknown> & {
  readonly receipt: ReturnType<typeof receiptOf>;
};
const withReceipt = (answer: Answer, change: object) => ({
  ...answer,
  receipt: { ...answer.receipt, ...change },
});

void test("a fork preview binds its command, Session and requested turn; the newest turn answers a request that names none", async () => {
  const previewed = {
    ...forkConfirmation,
    method: "session.fork.preview",
    path: "context-handoff",
  } as const;
  const request = {
    commandId: forkConfirmation.commandId,
    sessionId: SOURCE,
    turnId: "turn_02",
  };
  const seen: unknown[] = [];
  assert.deepEqual(
    await clientFor(previewed, seen).previewSessionFork(request, options),
    previewed,
  );
  assert.deepEqual(seen, [
    { method: "session.fork.preview", parameters: request },
  ]);
  const { turnId: _turnId, ...newest } = request;
  assert.deepEqual(
    await clientFor(previewed).previewSessionFork(newest, options),
    previewed,
  );
  await Promise.all(
    [
      { commandId: "command_other" },
      { sessionId: "session_other" },
      { turnId: "turn_other" },
    ].map((change) =>
      assert.rejects(
        clientFor(previewed).previewSessionFork(
          { ...request, ...change },
          options,
        ),
        hasCode("invalid_response"),
      ),
    ),
  );
});

/** What a Node answers for a switch preview that names `mode`. */
const previewOf = (mode?: "in-place") => ({
  ...successorSwitch,
  ...(mode === undefined ? {} : { mode }),
  method: "session.switch.preview",
  path: "context-handoff",
});

void test("a switch preview binds its command, Session and requested mode", async () => {
  const request = { commandId: "command_switch", sessionId: SOURCE, target };
  const inPlace = { ...request, mode: "in-place" } as const;
  const seen: unknown[] = [];
  assert.deepEqual(
    await clientFor(previewOf("in-place"), seen).previewSessionSwitch(
      inPlace,
      options,
    ),
    previewOf("in-place"),
  );
  assert.deepEqual(seen, [
    { method: "session.switch.preview", parameters: inPlace },
  ]);
  assert.deepEqual(
    await clientFor(previewOf()).previewSessionSwitch(request, options),
    previewOf(),
  );
  const mismatches: readonly (readonly [
    ReturnType<typeof previewOf>,
    typeof request & { readonly mode?: "in-place" },
  ])[] = [
    [previewOf("in-place"), { ...inPlace, commandId: "command_other" }],
    [previewOf("in-place"), { ...inPlace, sessionId: "session_other" }],
    [previewOf(), inPlace],
    [previewOf("in-place"), request],
  ];
  await Promise.all(
    mismatches.map(([answer, parameters]) =>
      assert.rejects(
        clientFor(answer).previewSessionSwitch(parameters, options),
        hasCode("invalid_response"),
      ),
    ),
  );
});

void test("a fork confirmation takes the create receipt of the Session it returns for the Session it named", async () => {
  const seen: unknown[] = [];
  assert.deepEqual(
    await clientFor(forked, seen).confirmSessionFork(forkConfirmation, options),
    forked,
  );
  assert.deepEqual(seen, [
    { method: "session.fork.confirm", parameters: forkConfirmation },
  ]);
});

void test("a fork confirmation reports an unknown outcome for any receipt or source that does not match", async () => {
  const answers = [
    withReceipt(forked, { commandId: "command_other" }),
    withReceipt(forked, { method: "session.fork.confirm" }),
    withReceipt(forked, { target: { id: NEW, type: "turn" } }),
    withReceipt(forked, { target: { id: SOURCE, type: "session" } }),
    { ...forked, sourceSessionId: "session_other" },
  ];
  await Promise.all(
    answers.map((answer) =>
      assert.rejects(
        clientFor(answer).confirmSessionFork(forkConfirmation, options),
        hasCode("outcome_unknown"),
      ),
    ),
  );
  await assert.rejects(
    clientFor(forked).confirmSessionFork(
      { ...forkConfirmation, sessionId: "session_other" },
      options,
    ),
    hasCode("outcome_unknown"),
  );
});

void test("a successor switch takes the create receipt of the new Session; an in-place switch its own receipt on the same Session", async () => {
  assert.deepEqual(
    await clientFor(switched).confirmSessionSwitch(successorSwitch, options),
    switched,
  );
  assert.deepEqual(
    await clientFor({ ...switched, mode: "new-session" }).confirmSessionSwitch(
      { ...successorSwitch, mode: "new-session" },
      options,
    ),
    { ...switched, mode: "new-session" },
  );
  assert.deepEqual(
    await clientFor(switchedInPlace).confirmSessionSwitch(
      inPlaceSwitch,
      options,
    ),
    switchedInPlace,
  );
});

void test("a successor switch reports an unknown outcome for an in-place answer or any receipt or source that does not match", async () => {
  const answers = [
    switchedInPlace,
    { ...switched, mode: "in-place" },
    withReceipt(switched, { commandId: "command_other" }),
    withReceipt(switched, { method: "session.switch.confirm" }),
    withReceipt(switched, { target: { id: NEW, type: "turn" } }),
    withReceipt(switched, { target: { id: SOURCE, type: "session" } }),
    { ...switched, sourceSessionId: "session_other" },
  ];
  await Promise.all(
    answers.map((answer) =>
      assert.rejects(
        clientFor(answer).confirmSessionSwitch(successorSwitch, options),
        hasCode("outcome_unknown"),
      ),
    ),
  );
});

void test("an in-place switch reports an unknown outcome for a successor answer or any receipt, Session or source that does not match", async () => {
  const { mode: _mode, ...modeless } = switchedInPlace;
  const answers = [
    switched,
    modeless,
    withReceipt(switchedInPlace, { commandId: "command_other" }),
    withReceipt(switchedInPlace, { method: "session.create" }),
    withReceipt(switchedInPlace, { target: { id: SOURCE, type: "turn" } }),
    withReceipt(switchedInPlace, { target: { id: NEW, type: "session" } }),
    { ...switchedInPlace, session: sessionOf(NEW) },
    { ...switchedInPlace, sourceSessionId: "session_other" },
  ];
  await Promise.all(
    answers.map((answer) =>
      assert.rejects(
        clientFor(answer).confirmSessionSwitch(inPlaceSwitch, options),
        hasCode("outcome_unknown"),
      ),
    ),
  );
});
