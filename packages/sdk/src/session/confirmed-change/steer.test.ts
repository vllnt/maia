import assert from "node:assert/strict";
import test from "node:test";

import { MAIA_PROTOCOL_VERSION } from "@maiaos/protocol";

import { createLocalNodeClient, MaiaClientError } from "../../index.js";

const at = "2026-10-03T12:00:00.000Z";
const options = { messageId: "request_01" };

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

/** One named case per answer the client has to refuse, so a failure names it. */
const refuses = (
  name: string,
  code: "invalid_response" | "outcome_unknown",
  run: () => Promise<unknown>,
) => {
  void test(name, () => assert.rejects(run(), hasCode(code)));
};

const running = {
  createdAt: at,
  id: "turn_01",
  input: { text: "Fix the build.", type: "text" },
  revision: "2",
  schemaVersion: 1,
  sessionId: "session_01",
  sessionRevision: "4",
  state: "running",
  updatedAt: at,
} as const;
const restarted = {
  ...running,
  id: "turn_02",
  input: { text: "Use the other API.", type: "text" },
  revision: "1",
  sessionRevision: "5",
  state: "queued",
} as const;

const request = {
  commandId: "command_steer",
  expectedRevision: "4",
  input: restarted.input,
  turnId: running.id,
} as const;
const seal = {
  inputDigest: "a".repeat(64),
  proof: "B".repeat(43),
  validUntil: at,
} as const;
const previewed = {
  ...request,
  ...seal,
  method: "turn.steer.preview",
  path: "interrupt-restart",
} as const;
const confirmation = { ...request, ...seal } as const;

const receipt = {
  actorId: "actor_local_user",
  aggregateRevision: "1",
  commandId: request.commandId,
  createdAt: at,
  eventCursor: "7",
  method: "turn.send",
  receiptId: "receipt_steer",
  schemaVersion: 1,
  state: "succeeded",
  target: { id: restarted.id, type: "turn" },
  updatedAt: at,
} as const;
/** An interrupt-restart: the send of the new turn, and the named turn interrupted. */
const restartedSteer = {
  delivery: "new",
  method: "turn.steer.confirm",
  path: "interrupt-restart",
  receipt,
  source: { ...running, state: "interrupted" },
  turn: restarted,
} as const;
/** A native steer: the running turn took the input under the steer's own receipt. */
const nativeSteer = {
  delivery: "new",
  method: "turn.steer.confirm",
  path: "native",
  receipt: {
    ...receipt,
    method: "turn.steer.confirm",
    target: { id: running.id, type: "turn" },
  },
  source: running,
  turn: running,
} as const;

void test("a steer preview sends turn.steer.preview and returns the preview of its command, turn and input", async () => {
  const seen: unknown[] = [];
  assert.deepEqual(
    await clientFor(previewed, seen).previewTurnSteer(request, options),
    previewed,
  );
  assert.deepEqual(seen, [
    { method: "turn.steer.preview", parameters: request },
  ]);
});

(
  [
    ["command", { commandId: "command_other" }],
    ["turn", { turnId: "turn_other" }],
    ["Session revision", { expectedRevision: "9" }],
    ["input", { input: { text: "Something else.", type: "text" } }],
  ] as const
).forEach(([name, changed]) => {
  refuses(
    `a steer preview refuses a preview of another ${name}`,
    "invalid_response",
    () =>
      clientFor({ ...previewed, ...changed }).previewTurnSteer(
        request,
        options,
      ),
  );
});

void test("a steer confirmation returns an interrupt-restart under the receipt of the new turn's send", async () => {
  const seen: unknown[] = [];
  assert.deepEqual(
    await clientFor(restartedSteer, seen).confirmTurnSteer(
      confirmation,
      options,
    ),
    restartedSteer,
  );
  assert.deepEqual(seen, [
    { method: "turn.steer.confirm", parameters: confirmation },
  ]);
});

void test("a steer confirmation returns a native steer under its own receipt on the running turn", async () => {
  assert.deepEqual(
    await clientFor(nativeSteer).confirmTurnSteer(confirmation, options),
    nativeSteer,
  );
});

refuses(
  "a steer confirmation refuses a receipt of another command",
  "outcome_unknown",
  () =>
    clientFor({
      ...restartedSteer,
      receipt: { ...receipt, commandId: "command_other" },
    }).confirmTurnSteer(confirmation, options),
);

refuses(
  "a steer confirmation refuses a steer of another turn",
  "outcome_unknown",
  () =>
    clientFor(restartedSteer).confirmTurnSteer(
      { ...confirmation, turnId: "turn_other" },
      options,
    ),
);

refuses(
  "a steer confirmation refuses a receipt that targets another turn",
  "outcome_unknown",
  () =>
    clientFor({
      ...restartedSteer,
      receipt: { ...receipt, target: { id: "turn_other", type: "turn" } },
    }).confirmTurnSteer(confirmation, options),
);

refuses(
  "a steer confirmation refuses a receipt that targets no turn",
  "outcome_unknown",
  () =>
    clientFor({
      ...restartedSteer,
      receipt: {
        ...receipt,
        target: { id: restarted.id, type: "session" },
      },
    }).confirmTurnSteer(confirmation, options),
);

refuses(
  "an interrupt-restart refuses the steer's own receipt in place of the send's",
  "outcome_unknown",
  () =>
    clientFor({
      ...restartedSteer,
      receipt: { ...receipt, method: "turn.steer.confirm" },
    }).confirmTurnSteer(confirmation, options),
);

refuses(
  "an interrupt-restart refuses a new turn that is the interrupted one",
  "outcome_unknown",
  () =>
    clientFor({
      ...restartedSteer,
      receipt: { ...receipt, target: { id: running.id, type: "turn" } },
      turn: running,
    }).confirmTurnSteer(confirmation, options),
);

refuses(
  "a native steer refuses a send's receipt in place of its own",
  "outcome_unknown",
  () =>
    clientFor({
      ...nativeSteer,
      receipt: { ...nativeSteer.receipt, method: "turn.send" },
    }).confirmTurnSteer(confirmation, options),
);

refuses(
  "a native steer refuses a turn other than the one it steered",
  "outcome_unknown",
  () =>
    clientFor({
      ...nativeSteer,
      receipt: {
        ...nativeSteer.receipt,
        target: { id: restarted.id, type: "turn" },
      },
      turn: restarted,
    }).confirmTurnSteer(confirmation, options),
);
