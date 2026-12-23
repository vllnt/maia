import assert from "node:assert/strict";
import test from "node:test";

import {
  classifyClientError,
  createLocalNodeClient,
  MaiaClientError,
} from "../../index.js";

const remote = (code: string, retryable = false) =>
  new MaiaClientError("remote_error", "The Node refused.", {
    remoteError: { code, message: "Refused.", retryable },
  });

const native = (reason: string) =>
  new MaiaClientError("cancelled", "Declined.", { cause: { reason } });

void test("shows the reason of a saturated or incompatible-protocol refusal, and of no other code", () => {
  const reason =
    "Host cpu headroom refused: measured 0.85 load/CPU; required <= 0.01 load/CPU.";
  const answered = (code: string, synthetic?: true) =>
    classifyClientError(
      new MaiaClientError("remote_error", "The Node refused.", {
        remoteError: { code, message: reason, retryable: true },
        ...(synthetic === undefined ? {} : { synthetic }),
      }),
      { mutation: true },
    );
  assert.equal(answered("saturated").message, reason);
  assert.equal(answered("protocol_incompatible").message, reason);
  assert.equal(answered("storage_conflict").message, undefined);
  assert.equal(answered("worktree_failed").message, undefined);
  // A refusal the SDK or its bridge built is not the Node's answer.
  assert.equal(answered("saturated", true).message, undefined);
  assert.deepEqual(
    [
      new MaiaClientError("transport_failure", "/home/user/socket refused"),
      new MaiaClientError("saturated", "Full."),
      new MaiaClientError("cancelled", "Declined."),
    ].map((local) => classifyClientError(local, { mutation: true }).message),
    [undefined, undefined, undefined],
  );
});

void test("an update prompt is a refusal that carries the Node's words, for a mutation and a read alike, never an unknown outcome", () => {
  const prompt =
    "This client speaks maia.protocol/v1alpha0; this Node serves maia.protocol/v1alpha1. Update the client.";
  const refused = new MaiaClientError("remote_error", "The Node refused.", {
    remoteError: {
      code: "protocol_incompatible",
      message: prompt,
      retryable: false,
    },
  });
  [true, false].forEach((mutation) => {
    assert.deepEqual(
      classifyClientError(refused, { mutation, operationId: "session.create" }),
      {
        _tag: "MaiaError",
        code: "protocol_incompatible",
        kind: "refused",
        message: prompt,
        operationId: "session.create",
        retryable: false,
      },
    );
  });
});

const refused = (remoteError: NonNullable<MaiaClientError["remoteError"]>) =>
  classifyClientError(
    new MaiaClientError("remote_error", "The Node refused.", { remoteError }),
    { mutation: true },
  );

void test("a host refusal names the host and its resource in fields, with the retry advice the Node sent", () => {
  const message =
    "Host disk headroom refused: measured 2.91 % free; required >= 10 % free (node.min_disk_free_percent).";
  const host = { code: "saturated", message, saturation: "host" } as const;
  assert.deepEqual(refused({ ...host, resource: "disk", retryable: true }), {
    _tag: "MaiaError",
    code: "saturated",
    kind: "refused",
    message,
    resource: "disk",
    retryable: true,
    saturation: "host",
  });
  assert.equal(
    refused({ ...host, resource: "cpu", retryable: false }).retryable,
    false,
  );
  assert.deepEqual(
    refused({ ...host, retryable: true, saturation: "account" }),
    {
      _tag: "MaiaError",
      code: "saturated",
      kind: "refused",
      message,
      retryable: true,
      saturation: "account",
    },
  );
});

void test("names a Node refusal by its code and keeps its retry advice", () => {
  assert.deepEqual(
    classifyClientError(remote("saturated", true), { mutation: true }),
    {
      _tag: "MaiaError",
      code: "saturated",
      kind: "refused",
      message: "Refused.",
      retryable: true,
    },
  );
  assert.deepEqual(
    classifyClientError(remote("role_denied"), { mutation: false }),
    {
      _tag: "MaiaError",
      code: "role_denied",
      kind: "denied",
      retryable: false,
    },
  );
  assert.deepEqual(
    classifyClientError(remote("terminal_program_not_admitted"), {
      mutation: true,
    }),
    {
      _tag: "MaiaError",
      code: "terminal_program_not_admitted",
      kind: "denied",
      retryable: false,
    },
  );
  assert.deepEqual(
    classifyClientError(remote("command_not_implemented"), { mutation: true }),
    {
      _tag: "MaiaError",
      code: "command_not_implemented",
      kind: "unavailable",
      retryable: false,
    },
  );
  assert.equal(
    classifyClientError(remote("outcome_unknown"), { mutation: true }).kind,
    "outcome_unknown",
  );
});

/** Every Node code the SDK sorts into a kind of its own, never `refused`. */
const SORTED_CODES = [
  ["authentication_failed", "denied"],
  ["authorization_failed", "denied"],
  ["role_denied", "denied"],
  ["session_message_cross_project", "denied"],
  ["terminal_program_not_admitted", "denied"],
  ["port_lease_conflict", "conflict"],
  ["revision_conflict", "conflict"],
  ["storage_conflict", "conflict"],
  ["port_lease_not_found", "not_found"],
  ["resource_not_found", "not_found"],
  ["command_not_implemented", "unavailable"],
  ["unsupported_method", "unavailable"],
] as const;

SORTED_CODES.forEach(([code, kind]) => {
  void test(`the Node's ${code} is ${kind} and final, whatever retry advice came with it`, () => {
    [true, false].forEach((mutation) => {
      assert.deepEqual(classifyClientError(remote(code, true), { mutation }), {
        _tag: "MaiaError",
        code,
        kind,
        retryable: false,
      });
    });
  });
});

/** The shell's reasons for a request it stopped before the Node saw it. */
const STOPPED_BEFORE_DISPATCH = [
  ["cancelled_before_dispatch", "cancelled", true],
  ["deadline_before_dispatch", "offline", true],
  ["credential_invalid", "denied", false],
  ["request_denied", "denied", false],
  ["node_connecting", "offline", true],
  ["node_unreachable", "offline", true],
] as const;

STOPPED_BEFORE_DISPATCH.forEach(([reason, kind, retryable]) => {
  void test(`the shell's ${reason} is ${kind} for a mutation and a read, never an unknown outcome`, () => {
    const stopped = new MaiaClientError("transport_failure", "Stopped.", {
      cause: { reason },
    });
    [true, false].forEach((mutation) => {
      assert.deepEqual(classifyClientError(stopped, { mutation }), {
        _tag: "MaiaError",
        code: reason,
        kind,
        retryable,
      });
    });
  });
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
      {
        _tag: "MaiaError",
        code: "cancelled",
        kind: "cancelled",
        retryable: true,
      },
      {
        _tag: "MaiaError",
        code: "deadline_exceeded",
        kind: "offline",
        retryable: true,
      },
      {
        _tag: "MaiaError",
        code: "saturated",
        kind: "offline",
        retryable: true,
      },
      {
        _tag: "MaiaError",
        code: "invalid_request",
        kind: "invalid",
        message: "Bad input.",
        retryable: false,
      },
      {
        _tag: "MaiaError",
        code: "outcome_unknown",
        kind: "outcome_unknown",
        retryable: true,
      },
    ],
  );
});

void test("a stale revision is a conflict and a missing target is not_found, named by operation", () => {
  assert.deepEqual(
    classifyClientError(remote("storage_conflict"), {
      mutation: true,
      operationId: "session.start",
    }),
    {
      _tag: "MaiaError",
      code: "storage_conflict",
      kind: "conflict",
      operationId: "session.start",
      retryable: false,
    },
  );
  assert.equal(
    classifyClientError(remote("resource_not_found"), { mutation: false }).kind,
    "not_found",
  );
});

void test("a platform's own reason wins over the transport code", () => {
  assert.deepEqual(
    classifyClientError(native("confirmation_declined"), { mutation: true }),
    {
      _tag: "MaiaError",
      code: "confirmation_declined",
      kind: "declined",
      retryable: false,
    },
  );
  assert.deepEqual(
    classifyClientError(native("confirmation_unavailable"), { mutation: true }),
    {
      _tag: "MaiaError",
      code: "confirmation_unavailable",
      kind: "refused",
      retryable: true,
    },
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
    _tag: "MaiaError",
    code: "confirmation_declined",
    kind: "declined",
    retryable: false,
  });
  const lost = await respond("outcome_unknown");
  assert.equal(lost.kind, "outcome_unknown");
});
