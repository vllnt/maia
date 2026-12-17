import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { calls, cliPackage } from "./sdk-decode.mjs";

/**
 * @typedef {{ correlationId?: string; payload?: { error?: { code?: string }; result?: object }; protocolVersion?: string }} Answered
 * @typedef {{ operationPath: string; origin: string }} Endpoint
 */

/** An answer's JSON, or nothing when it holds none. @param {string} text @returns {Answered} */
const answeredIn = (text) => {
  try {
    const parsed = /** @type {Answered} */ (JSON.parse(text));
    return parsed;
  } catch {
    return {};
  }
};

/**
 * Posts a request's envelope to the stand-in, as the SDK does, and fails
 * with the method it sent and what the stand-in answered: its status,
 * content type, correlation and protocol version, and the Node's error
 * code or the result's fields.
 * @param {Endpoint} endpoint @param {string} method @param {string} messageId
 */
const post = async (endpoint, method, messageId) => {
  const answer = await globalThis.fetch(
    `${endpoint.origin}${endpoint.operationPath}`,
    {
      body: JSON.stringify({
        messageId,
        payload: { method },
        protocolVersion: "maia.protocol/test",
      }),
      method: "POST",
    },
  );
  const parsed = answeredIn(await answer.text());
  const correlated =
    parsed.correlationId === messageId ? "correlated" : "uncorrelated";
  throw Object.assign(new Error("answered"), {
    code: `${method} ${String(answer.status)} ${String(answer.headers.get("content-type"))} ${correlated} ${String(parsed.protocolVersion)}`,
    remoteError: {
      code:
        parsed.payload?.error?.code ??
        Object.keys(parsed.payload?.result ?? {}).join(","),
    },
  });
};

/** A request's message ID. @param {object} request */
const messageOf = (request) =>
  /** @type {{ messageId: string }} */ (request).messageId;

/** A stand-in for the SDK's Node entry whose calls fail with what the stand-in answered (`post`). */
const echoing = {
  createNodeApiClient: (/** @type {object} */ options) => {
    const { endpoint } = /** @type {{ endpoint: Endpoint }} */ (options);
    return {
      shutdown: (/** @type {object} */ request) =>
        post(endpoint, "node.shutdown", messageOf(request)),
      status: (/** @type {object} */ request) =>
        post(endpoint, "node.status", messageOf(request)),
    };
  },
};

/** Rows as sorted text, to compare them in any order. @param {ReadonlyArray<unknown>} rows */
const sorted = (rows) => rows.map((row) => JSON.stringify(row)).toSorted();

/** Each answer the stand-in gives both calls: its status line and the code or fields it holds. */
const BOTH_CALLS = [
  [
    "a result with a field the contract does not hold",
    "200 application/json correlated maia.protocol/test",
    "accepted,method,unexpectedFutureField",
  ],
  ["a plain-text server error", "500 text/plain uncorrelated undefined", ""],
  [
    "an uncorrelated 413 frame_too_large",
    "413 application/json uncorrelated maia.protocol/test",
    "frame_too_large",
  ],
  [
    "an uncorrelated 426 protocol_incompatible",
    "426 application/json uncorrelated maia.protocol/test",
    "protocol_incompatible",
  ],
  ["malformed JSON", "200 application/json uncorrelated undefined", ""],
];

void test("the runner calls each answer with a read and a mutation, and the stand-in gives each as planned", async () => {
  const made = await calls(echoing);
  assert.deepEqual(
    sorted(
      made.map(({ answer, call, outcome }) => [
        answer,
        call,
        outcome.code,
        outcome.remote,
      ]),
    ),
    sorted([
      [
        "a correlated answer",
        "node.shutdown",
        "node.shutdown 200 application/json correlated maia.protocol/test",
        "accepted,method",
      ],
      ...BOTH_CALLS.flatMap(([answer, code, remote]) => [
        [answer, "node.status", `node.status ${String(code)}`, remote],
        [answer, "node.shutdown", `node.shutdown ${String(code)}`, remote],
      ]),
    ]),
  );
});

void test("the runner drives this checkout's CLI without an install, and refuses a launcher that runs no installed program", () => {
  assert.match(cliPackage(), /\/apps\/cli$/u);
  const folder = mkdtempSync(join(tmpdir(), "maia-sdk-decode-"));
  try {
    const launcher = join(folder, "maia");
    writeFileSync(launcher, '#!/bin/sh\nexec "$basedir/node" "$@"\n');
    assert.throws(
      () => cliPackage({ cli: launcher, node: launcher }),
      /launcher names no program/u,
    );
  } finally {
    rmSync(folder, { force: true, recursive: true });
  }
});
