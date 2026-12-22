import assert from "node:assert/strict";
import test from "node:test";

import { MAIA_PROTOCOL_VERSION } from "@maiaos/protocol";

import { createLocalNodeClient, MaiaClientError } from "../../index.js";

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

/** One named case per answer the client has to refuse, so a failure names it. */
const refuses = (
  name: string,
  code: "invalid_response" | "outcome_unknown",
  run: () => Promise<unknown>,
) => {
  void test(name, () => assert.rejects(run(), hasCode(code)));
};

const forkPreviewOf = (change: object = {}) => ({
  ...forkConfirmation,
  method: "session.fork.preview",
  path: "context-handoff",
  ...change,
});
const forkRequest = {
  commandId: forkConfirmation.commandId,
  sessionId: SOURCE,
  turnId: "turn_02",
} as const;

void test("a fork preview binds its command, Session and requested turn; the newest turn answers a request that names none", async () => {
  const seen: unknown[] = [];
  assert.deepEqual(
    await clientFor(forkPreviewOf(), seen).previewSessionFork(
      forkRequest,
      options,
    ),
    forkPreviewOf(),
  );
  assert.deepEqual(seen, [
    { method: "session.fork.preview", parameters: forkRequest },
  ]);
  const { turnId: _turnId, ...newest } = forkRequest;
  assert.deepEqual(
    await clientFor(forkPreviewOf()).previewSessionFork(newest, options),
    forkPreviewOf(),
  );
});

(
  [
    ["a retry", {}],
    ["an edit with its text", { text: "first" }],
  ] as const
).forEach(([name, rerun]) => {
  void test(`a fork preview keeps the rerun the request named: ${name}`, async () => {
    const answer = forkPreviewOf({ rerun });
    assert.deepEqual(
      await clientFor(answer).previewSessionFork(
        { ...forkRequest, rerun },
        options,
      ),
      answer,
    );
  });
});

(
  [
    ["command", { commandId: "command_other" }],
    ["Session", { sessionId: "session_other" }],
    ["turn", { turnId: "turn_other" }],
  ] as const
).forEach(([name, change]) => {
  refuses(
    `a fork preview for another ${name} is an invalid response`,
    "invalid_response",
    () =>
      clientFor(forkPreviewOf()).previewSessionFork(
        { ...forkRequest, ...change },
        options,
      ),
  );
});

(
  [
    ["adds a rerun", undefined, {}],
    ["drops a rerun", {}, undefined],
    ["edits a retry", {}, { text: "second" }],
    ["turns an edit into a retry", { text: "first" }, {}],
    ["replaces an edit's text", { text: "first" }, { text: "second" }],
  ] as const
).forEach(([name, asked, answered]) => {
  refuses(
    `a fork preview that ${name} is an invalid response`,
    "invalid_response",
    () =>
      clientFor(
        forkPreviewOf(answered === undefined ? {} : { rerun: answered }),
      ).previewSessionFork(
        asked === undefined ? forkRequest : { ...forkRequest, rerun: asked },
        options,
      ),
  );
});

/** What a Node answers for a switch preview that names `mode` and `target`. */
const previewOf = (
  mode?: "in-place",
  answeredTarget: Record<string, string> = target,
) => ({
  ...successorSwitch,
  ...(mode === undefined ? {} : { mode }),
  method: "session.switch.preview",
  path: "context-handoff",
  target: answeredTarget,
});
const switchRequest = {
  commandId: "command_switch",
  sessionId: SOURCE,
  target,
} as const;
const inPlaceRequest = { ...switchRequest, mode: "in-place" } as const;
const fullTarget = {
  connectionId: "connection_02",
  executor: "executor-a",
  model: "model-a",
} as const;

void test("a switch preview binds its command, Session, requested mode and target", async () => {
  const seen: unknown[] = [];
  assert.deepEqual(
    await clientFor(previewOf("in-place"), seen).previewSessionSwitch(
      inPlaceRequest,
      options,
    ),
    previewOf("in-place"),
  );
  assert.deepEqual(seen, [
    { method: "session.switch.preview", parameters: inPlaceRequest },
  ]);
  assert.deepEqual(
    await clientFor(previewOf()).previewSessionSwitch(switchRequest, options),
    previewOf(),
  );
  assert.deepEqual(
    await clientFor(previewOf(undefined, fullTarget)).previewSessionSwitch(
      { ...switchRequest, target: fullTarget },
      options,
    ),
    previewOf(undefined, fullTarget),
  );
});

(
  [
    [
      "another command",
      previewOf("in-place"),
      { ...inPlaceRequest, commandId: "command_other" },
    ],
    [
      "another Session",
      previewOf("in-place"),
      { ...inPlaceRequest, sessionId: "session_other" },
    ],
    ["no mode, asked in place", previewOf(), inPlaceRequest],
    ["in place, asked for no mode", previewOf("in-place"), switchRequest],
  ] as const
).forEach(([name, answer, parameters]) => {
  refuses(
    `a switch preview for ${name} is an invalid response`,
    "invalid_response",
    () => clientFor(answer).previewSessionSwitch(parameters, options),
  );
});

const otherTarget = {
  connectionId: "connection_other",
  executor: "executor-b",
  model: "model-b",
} as const;
(["connectionId", "executor", "model"] as const).forEach((field) => {
  const { [field]: _dropped, ...without } = fullTarget;
  (
    [
      ["replaces", fullTarget, { ...fullTarget, [field]: otherTarget[field] }],
      ["drops", fullTarget, without],
      ["adds", without, fullTarget],
    ] as const
  ).forEach(([name, asked, answered]) => {
    refuses(
      `a switch preview that ${name} the target's ${field} is an invalid response`,
      "invalid_response",
      () =>
        clientFor(previewOf(undefined, answered)).previewSessionSwitch(
          { ...switchRequest, target: asked },
          options,
        ),
    );
  });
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

/** A successor that is its source: the Session and its create receipt both name the Session the request named. */
const selfSuccessor = (answer: Answer) => ({
  ...withReceipt(answer, { target: { id: SOURCE, type: "session" } }),
  session: sessionOf(SOURCE),
});

(
  [
    [
      "another command's receipt",
      withReceipt(forked, { commandId: "command_other" }),
    ],
    [
      "another method's receipt",
      withReceipt(forked, { method: "session.fork.confirm" }),
    ],
    [
      "a receipt on a turn",
      withReceipt(forked, { target: { id: NEW, type: "turn" } }),
    ],
    [
      "a receipt on the source",
      withReceipt(forked, { target: { id: SOURCE, type: "session" } }),
    ],
    ["another source", { ...forked, sourceSessionId: "session_other" }],
    ["the source as its own successor", selfSuccessor(forked)],
  ] as const
).forEach(([name, answer]) => {
  refuses(
    `a fork confirmation with ${name} reports an unknown outcome`,
    "outcome_unknown",
    () => clientFor(answer).confirmSessionFork(forkConfirmation, options),
  );
});

refuses(
  "a fork confirmation of another Session reports an unknown outcome",
  "outcome_unknown",
  () =>
    clientFor(forked).confirmSessionFork(
      { ...forkConfirmation, sessionId: "session_other" },
      options,
    ),
);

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

(
  [
    ["an in-place answer", switchedInPlace],
    ["an in-place mode", { ...switched, mode: "in-place" }],
    [
      "another command's receipt",
      withReceipt(switched, { commandId: "command_other" }),
    ],
    [
      "another method's receipt",
      withReceipt(switched, { method: "session.switch.confirm" }),
    ],
    [
      "a receipt on a turn",
      withReceipt(switched, { target: { id: NEW, type: "turn" } }),
    ],
    [
      "a receipt on the source",
      withReceipt(switched, { target: { id: SOURCE, type: "session" } }),
    ],
    ["another source", { ...switched, sourceSessionId: "session_other" }],
    ["the source as its own successor", selfSuccessor(switched)],
  ] as const
).forEach(([name, answer]) => {
  refuses(
    `a successor switch with ${name} reports an unknown outcome`,
    "outcome_unknown",
    () => clientFor(answer).confirmSessionSwitch(successorSwitch, options),
  );
});

const { mode: _mode, ...modeless } = switchedInPlace;
(
  [
    ["a successor answer", switched],
    ["no mode", modeless],
    [
      "another command's receipt",
      withReceipt(switchedInPlace, { commandId: "command_other" }),
    ],
    [
      "a create receipt",
      withReceipt(switchedInPlace, { method: "session.create" }),
    ],
    [
      "a receipt on a turn",
      withReceipt(switchedInPlace, { target: { id: SOURCE, type: "turn" } }),
    ],
    [
      "a receipt on another Session",
      withReceipt(switchedInPlace, { target: { id: NEW, type: "session" } }),
    ],
    ["another Session", { ...switchedInPlace, session: sessionOf(NEW) }],
    [
      "another source",
      { ...switchedInPlace, sourceSessionId: "session_other" },
    ],
  ] as const
).forEach(([name, answer]) => {
  refuses(
    `an in-place switch with ${name} reports an unknown outcome`,
    "outcome_unknown",
    () => clientFor(answer).confirmSessionSwitch(inPlaceSwitch, options),
  );
});
