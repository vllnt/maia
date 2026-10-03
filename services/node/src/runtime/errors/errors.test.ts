import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  INTERACTION_EXPIRED_ERROR_CODE,
  PORT_LEASE_ERROR_CODES,
  SESSION_GUARD_ERROR_CODES,
  SESSION_ROLE_DENIED_ERROR_CODE,
} from "@maiaos/protocol";
import { Schema } from "effect";
import { expect, it } from "vitest";

import {
  asNodeRuntimeError,
  makeNodeRuntimeError,
  nodeRuntimeErrorCodeSchema,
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
 * Every way Node source can produce the failure a Session or turn stores: a
 * runtime error carrying one, a function returning one or a literal of one.
 */
const FAILURE_PRODUCER_PATTERNS = [
  /new NodeRuntimeError\(/gu,
  /\)\s*:\s*FailureDetail\b/gu,
  /:\s*FailureDetail\s*=(?!>)/gu,
  /\bfailure:\s*\{/gu,
];

/**
 * The reviewed matches. A new one fails the test below until a reviewer
 * confirms its message is Maia's own words, never vendor output, and adds it.
 */
const REVIEWED_FAILURE_PRODUCERS = [
  {
    count: 1,
    file: "harness/codex/session-protocol.ts",
    why: "fixed sentences by Codex error class and HTTP status",
  },
  {
    count: 4,
    file: "harness/codex/session.ts",
    why: "the classifier's details, a constant and a fixed suffix",
  },
  {
    count: 1,
    file: "orchestration/storage.ts",
    why: "not a Session failure: a dispatch's code and platform",
  },
  {
    count: 2,
    file: "runtime/errors/errors.ts",
    why: "a runtime error's own message, which already crosses the API",
  },
  {
    count: 3,
    file: "session/application/activation.ts",
    why: "constant sentences for refused, held and interrupted launches",
  },
  {
    count: 1,
    file: "session/turn/storage/record.ts",
    why: "not a producer: the turn read rebuilds what storage holds",
  },
];

const failureProducerCount = (source: string): number =>
  FAILURE_PRODUCER_PATTERNS.reduce(
    (count, pattern) => count + (source.match(pattern)?.length ?? 0),
    0,
  );

it("keeps every producer of a stored failure message reviewed", async () => {
  const entries = await readdir(SOURCE_ROOT, { recursive: true });
  const files = entries
    .filter((entry) => entry.endsWith(".ts") && !entry.endsWith(".test.ts"))
    .toSorted();
  const counted = await Promise.all(
    files.map(async (file) => ({
      count: failureProducerCount(
        await readFile(join(SOURCE_ROOT, file), "utf8"),
      ),
      file,
    })),
  );

  expect(counted.filter(({ count }) => count > 0)).toEqual(
    REVIEWED_FAILURE_PRODUCERS.map(({ count, file }) => ({ count, file })),
  );
});
