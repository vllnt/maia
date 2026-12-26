import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  INTERACTION_EXPIRED_ERROR_CODE,
  PORT_LEASE_ERROR_CODES,
  protocolErrorSchema,
  SESSION_GUARD_ERROR_CODES,
  SESSION_ROLE_DENIED_ERROR_CODE,
} from "@maiaos/protocol";
import { Schema } from "effect";
import { expect, it } from "vitest";

import {
  asNodeRuntimeError,
  makeNodeRuntimeError,
  makeSaturatedError,
  nodeRuntimeErrorCodeSchema,
  toProtocolError,
} from "./errors.js";

it("retains the protocol-owned interaction expiry code across the storage error boundary", () => {
  expect(INTERACTION_EXPIRED_ERROR_CODE).toBe("interaction_expired");
  expect(
    Schema.is(nodeRuntimeErrorCodeSchema)(INTERACTION_EXPIRED_ERROR_CODE),
  ).toBe(true);
  const error = makeNodeRuntimeError(
    INTERACTION_EXPIRED_ERROR_CODE,
    "The interaction has expired.",
  );
  expect(error.retryable).toBe(false);
  expect(
    asNodeRuntimeError(error, "storage_failed", "The operation failed."),
  ).toBe(error);
  expect(
    Schema.is(nodeRuntimeErrorCodeSchema)("interaction_wake_authorized"),
  ).toBe(false);
});

it("carries every protocol-owned port lease code across the storage error boundary", () => {
  PORT_LEASE_ERROR_CODES.forEach((code) => {
    expect(Schema.is(nodeRuntimeErrorCodeSchema)(code)).toBe(true);
  });
  const exhausted = makeNodeRuntimeError(
    "port_pool_exhausted",
    "No free port is left.",
    true,
  );
  expect(
    asNodeRuntimeError(exhausted, "storage_failed", "The operation failed."),
  ).toBe(exhausted);
});

it("carries the protocol-owned role and guard codes across the storage error boundary", () => {
  [
    SESSION_ROLE_DENIED_ERROR_CODE,
    ...Object.values(SESSION_GUARD_ERROR_CODES),
  ].forEach((code) => {
    expect(Schema.is(nodeRuntimeErrorCodeSchema)(code)).toBe(true);
  });
  const tripped = makeNodeRuntimeError(
    SESSION_GUARD_ERROR_CODES.maxLiveChildren,
    "The live children limit is 8 per parent Session.",
    true,
  );
  expect(
    asNodeRuntimeError(tripped, "storage_failed", "The operation failed."),
  ).toBe(tripped);
});

const SOURCE_ROOT = fileURLToPath(new URL("../..", import.meta.url));

/**
 * The direct ways Node source builds the failure a Session or turn stores: a
 * runtime error carrying one, a function returning one or a literal of one.
 * The fallback in `failureDetailOf` stores any runtime error's own message;
 * those messages already cross the API as Maia wrote them, and this scan
 * does not cover them.
 */
const FAILURE_PRODUCER_PATTERN =
  /new NodeRuntimeError\(|\)\s*:\s*FailureDetail\b|:\s*FailureDetail\s*=(?!>)|\bfailure:\s*\{/u;

/**
 * Each reviewed line, by file. A new one fails the test below until a
 * reviewer confirms its message is Maia's own words, never vendor output.
 */
const REVIEWED_FAILURE_PRODUCERS = [
  // Fixed sentences by Codex error class and HTTP status.
  "harness/codex/failure/failure.ts: ): FailureDetail => {",
  // A rejected request: a code from Maia's own method name, a fixed
  // sentence by cause class and the vendor's text as a redacted excerpt
  // (no control characters, home folders, values, credentials or long opaque
  // runs; at most 240 characters), cut to fit the stored message.
  "harness/codex/rejection/rejection.ts: ): FailureDetail => {",
  "harness/codex/rejection/rejection.ts: new NodeRuntimeError({",
  // The classifier's failure, a constant and Maia's fixed suffix.
  "harness/codex/session/turn-state.ts: new NodeRuntimeError({",
  "harness/codex/session/turn-state.ts: ): FailureDetail =>",
  "harness/codex/session/turn-state.ts: const retriedFailure = (state: TurnState): FailureDetail =>",
  "harness/codex/session/turns.ts: new NodeRuntimeError({",
  // Not a Session failure: an orchestration dispatch's code and platform.
  "orchestration/storage/aggregate.ts: failure: {",
  // Not a Session failure: the updater's record of a failed web step, which
  // holds the bounded message of its own install error, and the update
  // check's read of that record.
  "remote/update/control.ts: failure: {",
  "remote/update/run/web.ts: failure: {",
  // Not a producer: the routine fire read rebuilds the cause its turn holds.
  "routine/base/fires.ts: ? { failure: { code: value.failureCode, message: value.failureMessage } }",
  // Each usage-limit message is a fixed sentence selected by provider.
  "runtime/errors/errors.ts: new NodeRuntimeError({",
  // The fallback, and the factory that carries no failure.
  "runtime/errors/errors.ts: export const failureDetailOf = (error: NodeRuntimeError): FailureDetail => {",
  "runtime/errors/errors.ts: ): NodeRuntimeError => new NodeRuntimeError({ code, message, retryable });",
  // A runtime process that ended: the caller's constant message, no failure.
  "runtime/errors/errors.ts: new NodeRuntimeError({",
  // A saturated refusal with a caller's constant message and no failure.
  "runtime/errors/errors.ts: new NodeRuntimeError({",
  // Constant sentences for refused, held and interrupted launches. A revoked
  // grant reuses the Node's own refusal sentence through failureDetailOf.
  "session/application/activation/activation.ts: const notActivatable: FailureDetail = {",
  "session/application/activation/activation.ts: const heldFailure: FailureDetail = {",
  "session/application/activation/activation.ts: failure: {",
  // A constant sentence for an empty provider pool; it carries no failure.
  "session/application/switch/plan.ts: new NodeRuntimeError({",
  // Not a producer: the turn read rebuilds what storage holds.
  "session/turn/storage/record/record.ts: return { failure: { code: row.failureCode, message: row.failureMessage } };",
];

it("keeps every direct producer of a stored failure message reviewed", async () => {
  const entries = await readdir(SOURCE_ROOT, { recursive: true });
  const files = entries
    .filter((entry) => entry.endsWith(".ts") && !entry.endsWith(".test.ts"))
    .toSorted();
  const lines = await Promise.all(
    files.map(async (file) => {
      const source = await readFile(join(SOURCE_ROOT, file), "utf8");
      return source
        .split("\n")
        .filter((line) => FAILURE_PRODUCER_PATTERN.test(line))
        .map((line) => `${file}: ${line.trim()}`);
    }),
  );

  expect(lines.flat()).toEqual(REVIEWED_FAILURE_PRODUCERS);
});

it("answers a saturated refusal with what is full, and other errors without it", () => {
  const answers = [
    makeSaturatedError("admission", "The Node is busy."),
    makeSaturatedError("account", "The account is full."),
    makeSaturatedError({ host: "disk" }, "The disk is short."),
    makeNodeRuntimeError("saturated", "Still stopping.", true),
    makeNodeRuntimeError("storage_conflict", "Stale."),
  ].map((error) => protocolErrorSchema.parse(toProtocolError(error)));
  expect(answers).toEqual([
    {
      code: "saturated",
      message: "The Node is busy.",
      retryable: true,
      saturation: "admission",
    },
    {
      code: "saturated",
      message: "The account is full.",
      retryable: true,
      saturation: "account",
    },
    {
      code: "saturated",
      message: "The disk is short.",
      resource: "disk",
      retryable: true,
      saturation: "host",
    },
    { code: "saturated", message: "Still stopping.", retryable: true },
    { code: "storage_conflict", message: "Stale.", retryable: false },
  ]);
});
