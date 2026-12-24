import assert from "node:assert/strict";
import test from "node:test";

import { MAIA_PROTOCOL_VERSION } from "@maiaos/protocol";
import { Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";

import { MaiaClientError } from "../request/index.js";

import {
  listShellNodes,
  pairShellNode,
  selectShellNode,
  type ShellNodeSelectInvoke,
  type ShellNodesInvoke,
  type ShellPairInvoke,
  type ShellUnpairInvoke,
  unpairShellNode,
} from "./index.js";
import { pairShellNodeEffect, unpairShellNodeEffect } from "./pairing.js";

const CODE = "c".repeat(43);
const PAIRING = {
  clientId: "phone_01",
  code: CODE,
  commandId: "command_01",
  messageId: "request_01",
  origin: "http://127.0.0.1:4448",
} as const;
const PAIRED = {
  clientId: "phone_01",
  expiresAt: "2027-02-17T10:00:00.000Z",
  method: "node.pairing.redeem",
  pairingId: "pairing_01",
  receiptId: "receipt_01",
  replayed: false,
  role: "operator",
} as const;

type Sent = Parameters<ShellPairInvoke>[1];

/** A shell that answers each `shell_pair` with the Node's `result`, recording each request. */
const shellAnswering = (result: unknown) => {
  const sent: Sent[] = [];
  const invoke: ShellPairInvoke = (_command, parameters) => {
    sent.push(parameters);
    const { messageId } = parameters.envelope as { messageId: string };
    return Promise.resolve({
      correlationId: messageId,
      kind: "response",
      messageId: "response_01",
      payload: { ok: true, result },
      protocolVersion: MAIA_PROTOCOL_VERSION,
    });
  };
  return { invoke, sent };
};

const failure = async (call: Promise<unknown>): Promise<MaiaClientError> => {
  const error: unknown = await call.then(
    () => "resolved",
    (error_: unknown) => error_,
  );
  assert.ok(error instanceof MaiaClientError, String(error));
  return error;
};

void test("a pairing sends the redeem request once to shell_pair with the code and origin, and reports it", async () => {
  const shell = shellAnswering(PAIRED);
  assert.deepEqual(await pairShellNode(shell.invoke, PAIRING), PAIRED);
  assert.equal(shell.sent.length, 1);
  const [sent] = shell.sent;
  assert.equal(sent?.code, CODE);
  assert.equal(sent?.origin, PAIRING.origin);
  assert.equal(sent?.deadlineMs, 30_000);
  assert.deepEqual((sent?.envelope as { payload: unknown }).payload, {
    method: "node.pairing.redeem",
    parameters: { clientId: "phone_01", commandId: "command_01" },
  });
});

void test("a credential a shell passes on never reaches the page", async () => {
  const shell = shellAnswering({ ...PAIRED, credential: "k".repeat(43) });
  const paired = await pairShellNode(shell.invoke, PAIRING);
  assert.deepEqual(paired, PAIRED);
  assert.equal(Object.hasOwn(paired, "credential"), false);
});

void test("an origin the Node API refuses, or a malformed code, never reaches the shell", async () => {
  const shell = shellAnswering(PAIRED);
  const refused = [
    { ...PAIRING, origin: "https://192.0.2.10" },
    { ...PAIRING, origin: "https://example.com:443" },
    { ...PAIRING, origin: "http://203.0.113.7:4449" },
    { ...PAIRING, origin: "127.0.0.1:4448" },
    { ...PAIRING, code: "short" },
    { ...PAIRING, code: `${CODE} ` },
  ];
  const errors = await Promise.all(
    refused.map((pairing) => failure(pairShellNode(shell.invoke, pairing))),
  );
  assert.deepEqual(
    errors.map(({ code }) => code),
    refused.map(() => "invalid_request"),
  );
  assert.equal(shell.sent.length, 0);
  await pairShellNode(shell.invoke, {
    ...PAIRING,
    origin: "http://192.168.1.20:4449",
  });
  await pairShellNode(shell.invoke, {
    ...PAIRING,
    origin: "https://node.example.com",
  });
  assert.equal(shell.sent.length, 2);
});

const refusing: ShellPairInvoke = () =>
  Effect.runPromise(
    Effect.fail({ message: "rejected", reason: "credential_invalid" }),
  );

const silent: ShellPairInvoke = () =>
  new Promise<never>(() => {
    // The shell never answers.
  });

/** The code of the error a pairing rejected with. */
const codeOf = async (call: Promise<unknown>) => {
  const error = await failure(call);
  return error.code;
};

void test("the shell's typed refusal rejects, and a redemption for another client leaves the outcome unknown", async () => {
  assert.equal(
    await codeOf(pairShellNode(refusing, PAIRING)),
    "invalid_request",
  );
  const other = shellAnswering({ ...PAIRED, clientId: "phone_02" });
  assert.equal(
    await codeOf(pairShellNode(other.invoke, PAIRING)),
    "outcome_unknown",
  );
});

void test("a shell that never answers leaves the outcome unknown once its deadline and cancellation are past", async () => {
  const waited = { done: false };
  const code = await Effect.runPromise(
    Effect.gen(function* () {
      const fiber = yield* Effect.forkChild(
        Effect.flip(pairShellNodeEffect(silent, PAIRING)).pipe(
          Effect.tap(() =>
            Effect.sync(() => {
              waited.done = true;
            }),
          ),
        ),
      );
      yield* Effect.yieldNow;
      yield* TestClock.adjust("30 seconds");
      assert.equal(waited.done, false);
      yield* TestClock.adjust("2 seconds");
      const error = yield* Fiber.join(fiber);
      return error.code;
    }).pipe(Effect.provide(TestClock.layer())),
  );
  assert.equal(code, "outcome_unknown");
});

void test("a slow shell that answers the redemption after 7 seconds still pairs", async () => {
  const quick = shellAnswering(PAIRED);
  const answer = Promise.withResolvers<boolean>();
  const slow: ShellPairInvoke = (command, parameters) =>
    answer.promise.then(() => quick.invoke(command, parameters));
  const paired = await Effect.runPromise(
    Effect.gen(function* () {
      const fiber = yield* Effect.forkChild(pairShellNodeEffect(slow, PAIRING));
      yield* Effect.yieldNow;
      yield* TestClock.adjust("7 seconds");
      answer.resolve(true);
      return yield* Fiber.join(fiber);
    }).pipe(Effect.provide(TestClock.layer())),
  );
  assert.deepEqual(paired, PAIRED);
});

void test("an unpairing asks the shell once over shell_unpair and resolves on its null answer", async () => {
  const calls: string[] = [];
  const invoke: ShellUnpairInvoke = (command) => {
    calls.push(command);
    return Promise.resolve(JSON.parse("null"));
  };
  await unpairShellNode(invoke);
  assert.deepEqual(calls, ["shell_unpair"]);
});

void test("an unpairing of one paired Node names it to shell_unpair", async () => {
  const calls: unknown[] = [];
  const invoke: ShellUnpairInvoke = (command, parameters) => {
    calls.push([command, parameters]);
    return Promise.resolve(JSON.parse("null"));
  };
  await unpairShellNode(invoke, "node_b");
  assert.deepEqual(calls, [["shell_unpair", { nodeId: "node_b" }]]);
});

void test("the paired Nodes list decodes the shell's answer and refuses any other shape", async () => {
  const nodes = [
    { active: true, id: "node_a", label: "node-a.example.com" },
    { active: false, id: "node_b", label: "192.0.2.10:4449" },
  ];
  const answering =
    (answer: unknown): ShellNodesInvoke =>
    () =>
      Promise.resolve(answer);
  assert.deepEqual(await listShellNodes(answering(nodes)), nodes);
  assert.deepEqual(
    await Promise.all(
      [
        JSON.parse("null"),
        [{ active: "yes", id: "node_a", label: "a" }],
        [{ active: true, id: "node a", label: "a" }],
        [{ active: true, id: "node_a", label: "" }],
      ].map((answer) => codeOf(listShellNodes(answering(answer)))),
    ),
    [
      "invalid_response",
      "invalid_response",
      "invalid_response",
      "invalid_response",
    ],
  );
});

void test("a Node pick asks shell_node_select once and resolves on its null answer", async () => {
  const calls: unknown[] = [];
  const invoke: ShellNodeSelectInvoke = (command, parameters) => {
    calls.push([command, parameters]);
    return Promise.resolve(JSON.parse("null"));
  };
  await selectShellNode(invoke, "node_b");
  assert.deepEqual(calls, [["shell_node_select", { nodeId: "node_b" }]]);
  assert.equal(
    await codeOf(selectShellNode(() => Promise.resolve(true), "node_b")),
    "invalid_response",
  );
});

void test("an unpairing rejects any answer but null and a refusal, and leaves a silent shell's outcome unknown", async () => {
  const answering =
    (answer: unknown): ShellUnpairInvoke =>
    () =>
      Promise.resolve(answer);
  assert.deepEqual(
    await Promise.all(
      [true, {}, "forgot"].map((answer) =>
        codeOf(unpairShellNode(answering(answer))),
      ),
    ),
    ["invalid_response", "invalid_response", "invalid_response"],
  );
  const denied: ShellUnpairInvoke = () =>
    Effect.runPromise(
      Effect.fail({ message: "denied", reason: "request_denied" }),
    );
  assert.equal(await codeOf(unpairShellNode(denied)), "invalid_request");
  const quiet: ShellUnpairInvoke = () =>
    new Promise<never>(() => {
      // The shell never answers.
    });
  const code = await Effect.runPromise(
    Effect.gen(function* () {
      const fiber = yield* Effect.forkChild(
        Effect.flip(unpairShellNodeEffect(quiet)),
      );
      yield* Effect.yieldNow;
      yield* TestClock.adjust("7 seconds");
      const error = yield* Fiber.join(fiber);
      return error.code;
    }).pipe(Effect.provide(TestClock.layer())),
  );
  assert.equal(code, "outcome_unknown");
});
