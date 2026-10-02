import assert from "node:assert/strict";
import test from "node:test";

import {
  classifyClientError,
  createLocalNodeClient,
  MaiaClientError,
} from "../index.js";

const remote = (code: string, retryable = false) =>
  new MaiaClientError("remote_error", "The Node refused.", {
    remoteError: { code, message: "Refused.", retryable },
  });

const native = (reason: string) =>
  new MaiaClientError("cancelled", "Declined.", { cause: { reason } });

void test("names a Node refusal by its code and keeps its retry advice", () => {
  assert.deepEqual(
    classifyClientError(remote("saturated", true), { mutation: true }),
    {
      code: "saturated",
      kind: "refused",
      retryable: true,
    },
  );
  assert.deepEqual(
    classifyClientError(remote("role_denied"), { mutation: false }),
    { code: "role_denied", kind: "denied", retryable: false },
  );
  assert.deepEqual(
    classifyClientError(remote("command_not_implemented"), { mutation: true }),
    { code: "command_not_implemented", kind: "unavailable", retryable: false },
  );
  assert.equal(
    classifyClientError(remote("outcome_unknown"), { mutation: true }).kind,
    "outcome_unknown",
  );
});

void test("an unanswered mutation is outcome_unknown while the same failure of a read is offline", () => {
  const failures = [
    new MaiaClientError("transport_failure", "Lost."),
    new MaiaClientError("invalid_response", "Unreadable."),
    new Error("A client timeout."),
  ];
  assert.deepEqual(
    failures.map(
      (error) => classifyClientError(error, { mutation: true }).kind,
    ),
    ["outcome_unknown", "outcome_unknown", "outcome_unknown"],
  );
  assert.deepEqual(
    failures.map(
      (error) => classifyClientError(error, { mutation: false }).kind,
    ),
    ["offline", "invalid", "offline"],
  );
});

void test("a request that never left is cancelled, offline or invalid, never unknown", () => {
  assert.deepEqual(
    [
      new MaiaClientError("cancelled", "Cancelled."),
      new MaiaClientError("deadline_exceeded", "Expired before dispatch."),
      new MaiaClientError("saturated", "Full."),
      new MaiaClientError("invalid_request", "Bad input."),
      new MaiaClientError("outcome_unknown", "Lost after dispatch."),
    ].map((error) => classifyClientError(error, { mutation: true })),
    [
      { code: "cancelled", kind: "cancelled", retryable: true },
      { code: "deadline_exceeded", kind: "offline", retryable: true },
      { code: "saturated", kind: "offline", retryable: true },
      { code: "invalid_request", kind: "invalid", retryable: false },
      { code: "outcome_unknown", kind: "outcome_unknown", retryable: true },
    ],
  );
});

void test("a platform's own reason wins over the transport code", () => {
  assert.deepEqual(
    classifyClientError(native("confirmation_declined"), { mutation: true }),
    { code: "confirmation_declined", kind: "declined", retryable: false },
  );
  assert.deepEqual(
    classifyClientError(native("confirmation_unavailable"), { mutation: true }),
    { code: "confirmation_unavailable", kind: "refused", retryable: true },
  );
  assert.equal(
    classifyClientError(native("request_denied"), { mutation: false }).kind,
    "denied",
  );
  assert.equal(
    classifyClientError(native("something_else"), { mutation: false }).kind,
    "cancelled",
  );
});

/** A client whose transport stops every request as a platform would, with `reason`. */
const stoppedBy = (reason: string) =>
  createLocalNodeClient({
    request: () =>
      Promise.reject(
        new MaiaClientError("cancelled", "Stopped.", { cause: { reason } }),
      ),
  });

const respond = (reason: string) =>
  stoppedBy(reason)
    .respondToInteraction(
      {
        answer: { kind: "text", value: "Target main." },
        commandId: "command_answer",
        expectedRevision: "1",
        interactionId: "interaction_01",
      },
      { messageId: "request_01" },
    )
    .then(
      () => assert.fail("The request should fail."),
      (error: unknown) => classifyClientError(error, { mutation: true }),
    );

void test("a declined native confirmation stays declined through a mutation, not outcome_unknown", async () => {
  assert.deepEqual(await respond("confirmation_declined"), {
    code: "confirmation_declined",
    kind: "declined",
    retryable: false,
  });
  const lost = await respond("outcome_unknown");
  assert.equal(lost.kind, "outcome_unknown");
});
