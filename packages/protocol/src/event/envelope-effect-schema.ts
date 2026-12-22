import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SchemaGetter from "effect/SchemaGetter";
import * as SchemaIssue from "effect/SchemaIssue";

import {
  protocolIdentifierEffectSchema as id,
  recordedAtEffectSchema,
} from "../envelope/effect-schema.js";

import { EVENT_KIND_PATTERN, EVENT_SCHEMA_VERSION } from "./format/index.js";

const MAX_SIGNED_64 = 9_223_372_036_854_775_807n;
/** Total: a failed pattern check still runs this filter, so it guards BigInt. */
const withinSigned64 = (value: string): boolean =>
  /^[0-9]{1,19}$/u.test(value) && BigInt(value) <= MAX_SIGNED_64;

/** A position as a decimal string, so a 64-bit value stays lossless. */
const positiveSequence = Schema.String.check(
  Schema.isPattern(/^[1-9][0-9]{0,18}$/u),
  Schema.makeFilter(withinSigned64, { expected: "a 64-bit sequence" }),
);
const cursorSequence = Schema.String.check(
  Schema.isPattern(/^(?:0|[1-9][0-9]{0,18})$/u),
  Schema.makeFilter(withinSigned64, { expected: "a 64-bit sequence" }),
);

/** A payload nested deeper than this fails to decode, as does a cyclic one. */
const MAX_PAYLOAD_DEPTH = 32;

const isPlainObject = (value: unknown): value is Record<string, unknown> => {
  if (typeof value !== "object" || value === null) return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
};

/** A dense plain array: its own keys are its indexes and `length`. */
const copyArray = (value: readonly unknown[], depth: number): unknown[] => {
  const { length } = value;
  const keys = Reflect.ownKeys(value);
  const dense =
    Object.getPrototypeOf(value) === Array.prototype &&
    keys.length === length + 1 &&
    keys.every(
      (key) =>
        key === "length" ||
        (typeof key === "string" &&
          /^(?:0|[1-9][0-9]*)$/u.test(key) &&
          Number(key) < length),
    );
  if (!dense) throw new Error("payload array is not plain");
  // An array-like source skips the iterator protocol a payload could replace.
  return Array.from({ length }, (_, index) =>
    copyJson(value[index], depth + 1),
  );
};

/**
 * Copies JSON data in one pass, reading each own enumerable string key once.
 * It throws on anything `JSON.stringify` would not round-trip: bigint,
 * undefined, NaN, Date, a symbol key, a foreign prototype or deep nesting.
 */
const copyJson = (value: unknown, depth: number): unknown => {
  if (value === null || typeof value === "string") return value;
  if (typeof value === "boolean") return value;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (depth >= MAX_PAYLOAD_DEPTH) throw new Error("payload too deep");
  if (Array.isArray(value)) {
    return copyArray(value, depth);
  }
  if (!isPlainObject(value) || Object.getOwnPropertySymbols(value).length > 0) {
    throw new Error("payload is not plain JSON");
  }
  return Object.fromEntries(
    Object.keys(value).map((key) => [key, copyJson(value[key], depth + 1)]),
  );
};

const invalidPayload = new SchemaIssue.InvalidValue({
  message: "Expected a plain JSON object",
});

/** Runs on the raw input and returns a copy, so a getter or Proxy cannot lie. */
const jsonObject = Schema.Unknown.pipe(
  Schema.decodeTo(Schema.Record(Schema.String, Schema.Unknown), {
    decode: SchemaGetter.transformEffect((input: unknown) =>
      Effect.try({
        catch: () => invalidPayload,
        try: () => {
          if (!isPlainObject(input)) throw new Error("not an object");
          return copyJson(input, 0) as Record<string, unknown>;
        },
      }),
    ),
    encode: SchemaGetter.passthrough(),
  }),
);

/** UTC with three fractional digits: the journal's own timestamp form. */
const eventTimestamp = recordedAtEffectSchema.check(
  Schema.isPattern(/\.[0-9]{3}Z$/u),
);

export const eventIdEffectSchema = Schema.String.check(
  Schema.isPattern(/^event_[0-7][0-9A-HJKMNP-TV-Z]{25}$/u),
);
export const eventKindEffectSchema = Schema.String.check(
  Schema.isMaxLength(128),
  Schema.isPattern(EVENT_KIND_PATTERN),
);
export const eventSequenceEffectSchema = positiveSequence;
/** A journal position; zero is the position before the first event. */
export const eventCursorSequenceEffectSchema = cursorSequence;

const eventSubjectEffectSchema = Schema.Struct({
  id,
  seq: positiveSequence,
  type: id,
});

/** The envelope every event carries, in the journal and on the wire. */
export const eventEnvelopeEffectSchema = Schema.Struct({
  command: Schema.optional(id),
  id: eventIdEffectSchema,
  kind: eventKindEffectSchema,
  node: id,
  payload: jsonObject,
  schemaVersion: Schema.Literal(EVENT_SCHEMA_VERSION),
  seq: positiveSequence,
  source: id,
  subject: eventSubjectEffectSchema,
  ts: eventTimestamp,
  v: Schema.Int.check(Schema.isBetween({ maximum: 65_535, minimum: 1 })),
}).check(
  Schema.makeFilter((event) => event.kind.split(".")[0] === event.source, {
    expected: "a source equal to the first segment of the kind",
  }),
);

/** What a signed cursor carries; the Node alone mints and verifies it. */
export const eventCursorClaimsEffectSchema = Schema.Struct({
  epoch: id,
  expiresAt: recordedAtEffectSchema,
  filterDigest: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u)),
  node: id,
  seq: cursorSequence,
});

/** The opaque token a client stores and returns. */
export const eventCursorEffectSchema = Schema.String.check(
  Schema.isPattern(/^ev1\.[A-Za-z0-9_-]{16,2048}$/u),
);
/** A map of per-Node cursors, signed by the control Node. */
export const federatedEventCursorEffectSchema = Schema.String.check(
  Schema.isPattern(/^evf1\.[A-Za-z0-9_-]{16,16384}$/u),
);
