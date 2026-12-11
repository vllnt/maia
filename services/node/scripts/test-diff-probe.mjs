import { Buffer } from "node:buffer";
import process from "node:process";
import { text } from "node:stream/consumers";

import {
  canonicalOrchestrationRunCreateParametersJson,
  canonicalOrchestrationTaskGraphJson,
} from "@maiaos/protocol";

import {
  filterDigest,
  mintCursor,
  verifyCursor,
} from "../dist/events/cursor.js";
import {
  decodeEventId,
  encodeEventId,
  nextEventIdState,
} from "../dist/events/event-id.js";
import {
  decodeProcessHostMessage,
  encodeProcessHostMessage,
} from "../dist/runtime/process/resource/native-host/protocol/index.js";

/**
 * The Node target's codec probe for `pnpm test:diff`
 * (scripts/quality/test-diff.mjs): it reads `{ vectors: [{ id, kind, input }] }`
 * on stdin and writes `{ results: [{ id, output } | { id, error }] }` on
 * stdout, running each vector through the built Node's own encoders. Bytes
 * travel as hex; a key, nonce or frame input is hex the probe decodes. A
 * native build ships a probe with the same contract, so the suite compares
 * bytes without importing either build. In JSON, `{ "$bytes": hex }` stands
 * for bytes and `{ "$bigint": decimal }` for a bigint, both ways.
 */

/** @param {unknown} value @returns {unknown} */
const fromJson = (value) => {
  if (Array.isArray(value)) return value.map(fromJson);
  if (typeof value !== "object" || value === null) return value;
  if ("$bytes" in value && typeof value.$bytes === "string")
    return Buffer.from(value.$bytes, "hex");
  if ("$bigint" in value && typeof value.$bigint === "string")
    return BigInt(value.$bigint);
  return Object.fromEntries(
    Object.entries(value).map(([key, entry]) => [key, fromJson(entry)]),
  );
};

/** @param {unknown} value @returns {unknown} */
const toJson = (value) => {
  if (typeof value === "bigint") return { $bigint: value.toString() };
  if (value instanceof Uint8Array)
    return { $bytes: Buffer.from(value).toString("hex") };
  if (Array.isArray(value)) return value.map(toJson);
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, entry]) => [key, toJson(entry)]),
  );
};

/**
 * @template TValue
 * @param {unknown} input @returns {TValue} the vector's input, typed by its kind
 */
const as = (input) => /** @type {TValue} */ (fromJson(input));

/**
 * @typedef {import("../src/events/event-id.ts").EventIdState} EventIdState
 * @typedef {import("../src/events/cursor.ts").CursorFilter} CursorFilter
 * @typedef {import("@maiaos/protocol").EventCursorClaims} EventCursorClaims
 * @typedef {import("@maiaos/protocol").OrchestrationTaskGraph} TaskGraph
 * @typedef {import("@maiaos/protocol").OrchestrationRunCreateParameters} RunCreateParameters
 * @typedef {import("../src/runtime/process/resource/native-host/protocol/index.ts").ProcessHostMessage} HostMessage
 */

/** @param {{ claims: EventCursorClaims; key: Buffer }} input */
const mint = ({ claims, key }) => mintCursor(key, claims);

/** @param {{ digest: string; key: Buffer; now: string; token: string }} input */
const verify = ({ digest, key, now, token }) =>
  verifyCursor(key, token, { digest, now });

/** @param {{ now: string; previous: EventIdState | "none"; random: string }} input */
const next = ({ now, previous, random }) =>
  toJson(
    nextEventIdState(
      previous === "none" ? undefined : previous,
      BigInt(now),
      () => BigInt(random),
    ),
  );

/** @param {{ message: HostMessage; nonce: Buffer }} input */
const encodeHost = ({ message, nonce }) =>
  encodeProcessHostMessage(nonce, message).toString("hex");

/**
 * Each vector kind and the codec it runs; the codec types its input.
 * @type {ReadonlyMap<string, (input: unknown) => unknown>}
 */
const codecs = new Map([
  ["cursor.filter-digest", (input) => filterDigest(as(input))],
  ["cursor.mint", (input) => mint(as(input))],
  ["cursor.verify", (input) => verify(as(input))],
  ["event-id.decode", (input) => toJson(decodeEventId(as(input)) ?? "none")],
  ["event-id.encode", (input) => encodeEventId(as(input))],
  ["event-id.next", (input) => next(as(input))],
  ["host.decode", (input) => toJson(decodeProcessHostMessage(as(input)))],
  ["host.encode", (input) => encodeHost(as(input))],
  [
    "json.stringify",
    (input) => JSON.stringify(JSON.parse(/** @type {string} */ (input))),
  ],
  [
    "orchestration.graph",
    (input) =>
      canonicalOrchestrationTaskGraphJson(/** @type {TaskGraph} */ (input)),
  ],
  [
    "orchestration.run-create",
    (input) =>
      canonicalOrchestrationRunCreateParametersJson(
        /** @type {RunCreateParameters} */ (input),
      ),
  ],
]);

/** @param {unknown} error */
const describeError = (error) => ({
  name: error instanceof Error ? error.name : "unknown",
  ...(typeof error === "object" && error !== null && "reason" in error
    ? { reason: error.reason }
    : {}),
});

/** @param {{ id: string; input: unknown; kind: string }} vector */
const run = ({ id, input, kind }) => {
  try {
    const codec = codecs.get(kind);
    if (codec === undefined) throw new TypeError(`unknown vector kind ${kind}`);
    return { id, output: codec(input) };
  } catch (error) {
    return { error: describeError(error), id };
  }
};

/** @type {{ vectors: Array<{ id: string; input: unknown; kind: string }> }} */
const { vectors } = JSON.parse(await text(process.stdin));
process.stdout.write(`${JSON.stringify({ results: vectors.map(run) })}\n`);
