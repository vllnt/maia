import { describe, expect, it } from "vitest";

import {
  EVENT_CURSOR_PREFIX,
  EVENT_KIND_PATTERN,
  EVENT_KIND_REGISTRY,
  EVENT_SOURCES,
  eventCursorClaimsSchema,
  eventCursorSchema,
  eventEnvelopeSchema,
  eventsReadParametersSchema,
  eventsReadResultSchema,
  federatedEventCursorSchema,
  findEventKind,
  MAX_EVENT_PAYLOAD_BYTES,
} from "./index.js";

const envelope = {
  id: "event_01ARZ3NDEKTSV4RRFFQ69G5FAV",
  kind: "session.stopped",
  node: "node_01",
  payload: { reason: "requested" },
  schemaVersion: "maia.event.v2",
  seq: "42",
  source: "session",
  subject: { id: "session_01", seq: "3", type: "session" },
  ts: "2026-10-31T12:00:00.000Z",
  v: 1,
} as const;
const claims = {
  epoch: "epoch_01",
  expiresAt: "2026-10-31T13:00:00.000Z",
  filterDigest: "a".repeat(64),
  node: "node_01",
  seq: "0",
} as const;

class Custom {
  readonly value = 1;
}
const deep = Array.from({ length: 40 }).reduce<unknown>(
  (inner) => ({ inner }),
  {},
) as Record<string, unknown>;
const cyclic: { self?: unknown } = {};
cyclic.self = cyclic;

const throwingGetter = {
  get boom(): number {
    throw new Error("boom");
  },
};
const revoked = Proxy.revocable({}, {});
revoked.revoke();
const symbolKeyed = { [Symbol("hidden")]: 1 };

class Subclassed extends Array<unknown> {}
const iterated: unknown[] = [1n];
Object.defineProperty(iterated, Symbol.iterator, {
  value: function* iterator() {
    yield 7;
  },
});
const sparse: unknown[] = [];
sparse[2] = 1;
const named: unknown[] & { extra?: number } = [1];
named.extra = 1;

const accepts = (value: unknown): boolean =>
  eventEnvelopeSchema.safeParse(value).success;

describe("event envelope", () => {
  it("accepts a nested JSON payload", () => {
    expect(
      accepts({
        ...envelope,
        payload: JSON.parse(
          '{"a":[1,"x",null,true,{"b":[]}],"c":{}}',
        ) as object,
      }),
    ).toBe(true);
  });
  it("returns a stable copy even when a getter changes between reads", () => {
    let reads = 0;
    const shifting = {
      get n(): bigint | number {
        reads += 1;
        return reads === 1 ? 1 : 1n;
      },
    };
    const result = eventEnvelopeSchema.safeParse({
      ...envelope,
      payload: shifting,
    });
    expect(
      result.success &&
        JSON.stringify(result.data.payload) === JSON.stringify({ n: 1 }),
    ).toBe(true);
    expect(reads).toBe(1);
  });
  it("accepts the envelope and an optional command", () => {
    expect(accepts(envelope)).toBe(true);
    expect(accepts({ ...envelope, command: "command_01" })).toBe(true);
  });

  it.each([
    ["an unknown field", { ...envelope, extra: true }],
    ["a numeric seq", { ...envelope, seq: 42 }],
    ["a seq of zero", { ...envelope, seq: "0" }],
    ["a seq past 64 bits", { ...envelope, seq: "9223372036854775808" }],
    [
      "a lower-case id",
      { ...envelope, id: "event_01arz3ndektsv4rrffq69g5fav" },
    ],
    [
      "an id with another prefix",
      { ...envelope, id: "node_01ARZ3NDEKTSV4RRFFQ69G5FAV" },
    ],
    ["a one-segment kind", { ...envelope, kind: "session" }],
    [
      "a source that is not the kind's first segment",
      { ...envelope, source: "turn" },
    ],
    ["version zero", { ...envelope, v: 0 }],
    ["a payload that is not an object", { ...envelope, payload: "text" }],
    ["a wrong discriminator", { ...envelope, schemaVersion: "maia.event.v1" }],
    [
      "a subject with an unknown field",
      { ...envelope, subject: { ...envelope.subject, extra: 1 } },
    ],
    [
      "a subject seq as a number",
      { ...envelope, subject: { ...envelope.subject, seq: 3 } },
    ],
    ["a non-numeric seq", { ...envelope, seq: "abc" }],
    [
      "a fractional subject seq",
      { ...envelope, subject: { ...envelope.subject, seq: "1.5" } },
    ],
    [
      "a timestamp without a fraction",
      { ...envelope, ts: "2026-10-31T12:00:00Z" },
    ],
    [
      "a timestamp with microseconds",
      { ...envelope, ts: "2026-10-31T12:00:00.123456Z" },
    ],
    ["a throwing getter", { ...envelope, payload: throwingGetter }],
    ["a revoked Proxy payload", { ...envelope, payload: revoked.proxy }],
    ["a symbol key in the payload", { ...envelope, payload: symbolKeyed }],
    [
      "an array with a custom iterator",
      { ...envelope, payload: { a: iterated } },
    ],
    [
      "an array subclass",
      { ...envelope, payload: { a: Subclassed.from([1]) } },
    ],
    ["a sparse array", { ...envelope, payload: { a: sparse } }],
    ["an array with a named property", { ...envelope, payload: { a: named } }],
    ["a Date payload", { ...envelope, payload: new Date(0) }],
    ["a Map payload", { ...envelope, payload: new Map([["a", 1]]) }],
    ["a class instance payload", { ...envelope, payload: new Custom() }],
    ["a cyclic payload", { ...envelope, payload: cyclic }],
    ["a payload nested past the depth bound", { ...envelope, payload: deep }],
    ["a bigint payload value", { ...envelope, payload: { n: 1n } }],
    ["a function payload value", { ...envelope, payload: { f: () => 1 } }],
    ["an undefined payload value", { ...envelope, payload: { u: undefined } }],
    ["an infinite payload value", { ...envelope, payload: { n: Infinity } }],
    ["a date payload value", { ...envelope, payload: { d: new Date(0) } }],
    [
      "a nested non-JSON payload value",
      { ...envelope, payload: { a: [{ n: Number.NaN }] } },
    ],
  ])("rejects %s", (_name, value) => {
    expect(accepts(value)).toBe(false);
  });
});

describe("event kind grammar", () => {
  it.each([
    "session.stopped",
    "remote_node.ready",
    "team-workspace.bootstrapped",
    "execution.worktree.create.prepared",
  ])("accepts %s", (kind) => {
    expect(EVENT_KIND_PATTERN.test(kind)).toBe(true);
  });
  it.each([
    "session",
    "Session.stopped",
    "session..stopped",
    "session.1x",
    "a.b.c.d.e.f",
    "_x.y",
  ])("rejects %s", (kind) => {
    expect(EVENT_KIND_PATTERN.test(kind)).toBe(false);
  });
});

describe("event cursors", () => {
  it("accepts claims, including the start position", () => {
    expect(eventCursorClaimsSchema.safeParse(claims).success).toBe(true);
  });
  it.each([
    ["an unknown field", { ...claims, extra: 1 }],
    ["a numeric seq", { ...claims, seq: 0 }],
    ["a short filter digest", { ...claims, filterDigest: "abc" }],
    ["a missing epoch", { ...claims, epoch: undefined }],
    ["a non-numeric seq", { ...claims, seq: "NaN" }],
  ])("rejects claims with %s", (_name, value) => {
    expect(eventCursorClaimsSchema.safeParse(value).success).toBe(false);
  });
  it("accepts only the right token prefix", () => {
    const body = "A".repeat(32);
    expect(
      eventCursorSchema.safeParse(`${EVENT_CURSOR_PREFIX}${body}`).success,
    ).toBe(true);
    expect(eventCursorSchema.safeParse(`evf1.${body}`).success).toBe(false);
    expect(federatedEventCursorSchema.safeParse(`evf1.${body}`).success).toBe(
      true,
    );
    expect(federatedEventCursorSchema.safeParse(`ev1.${body}`).success).toBe(
      false,
    );
    expect(
      eventCursorSchema.safeParse(`${EVENT_CURSOR_PREFIX}short`).success,
    ).toBe(false);
  });
});

const payloadOf = (kind: string, payload: unknown) =>
  findEventKind(kind)?.payloadSchema?.safeParse(payload).success;

describe("event kind registry", () => {
  it("registers each kind once, in the grammar, under its first segment", () => {
    const kinds = EVENT_KIND_REGISTRY.map((entry) => entry.kind);
    expect(new Set(kinds).size).toBe(kinds.length);
    expect(kinds.every((kind) => EVENT_KIND_PATTERN.test(kind))).toBe(true);
    expect(
      EVENT_KIND_REGISTRY.every(
        (entry) =>
          entry.kind.split(".")[0] === entry.source &&
          EVENT_SOURCES.includes(entry.source) &&
          entry.maxPayloadBytes <= MAX_EVENT_PAYLOAD_BYTES,
      ),
    ).toBe(true);
  });
  it("registers the terminal outcome-unknown kind that SQL writes directly", () => {
    expect(findEventKind("terminal.mutation.outcome-unknown")?.exposure).toBe(
      "internal",
    );
  });
  it("registers the native steer receipt as an internal turn kind", () => {
    expect(findEventKind("turn.steered")).toMatchObject({
      exposure: "internal",
      source: "turn",
    });
  });
  it("registers the promote and edit receipts as internal turn kinds", () => {
    const kinds = ["turn.promoted", "turn.promote.lost", "turn.edited"];
    expect(kinds.map((kind) => findEventKind(kind))).toMatchObject(
      kinds.map(() => ({ exposure: "internal", source: "turn" })),
    );
  });
  it("registers a turn's compaction as an internal turn kind", () => {
    expect(findEventKind("turn.compacted")).toMatchObject({
      exposure: "internal",
      source: "turn",
      version: 1,
    });
  });
  it("registers the pairing change as an internal node kind", () => {
    expect(findEventKind("node.pairing.changed")).toMatchObject({
      exposure: "internal",
      source: "node",
    });
  });
  it("registers the principal change as an internal node kind", () => {
    expect(findEventKind("node.principal.changed")).toMatchObject({
      exposure: "internal",
      source: "node",
    });
  });
  it("registers the reach change as an internal node kind", () => {
    expect(findEventKind("node.reach.changed")).toMatchObject({
      exposure: "internal",
      source: "node",
    });
    expect(findEventKind("node.snapshot.restored")).toMatchObject({
      exposure: "internal",
      source: "node",
    });
  });
  it("registers the update controls as internal node kinds", () => {
    [
      "node.update.apply-requested",
      "node.update.paused",
      "node.update.policy-set",
      "node.update.resumed",
      "node.update.rollback-requested",
    ].forEach((kind) => {
      expect(findEventKind(kind)).toMatchObject({
        exposure: "internal",
        source: "node",
      });
    });
  });
  it("registers the update kinds as internal with strict payloads", () => {
    ["update.started", "update.done", "update.rolled_back"].forEach((kind) => {
      expect(findEventKind(kind)).toMatchObject({
        exposure: "internal",
        maxPayloadBytes: 512,
        source: "update",
      });
    });
    const started = { from: "0.1.0-a", to: "0.1.0-b", updateId: "upd_1" };
    expect(payloadOf("update.started", started)).toBe(true);
    expect(payloadOf("update.done", { to: "0.1.0-b", updateId: "upd_1" })).toBe(
      true,
    );
    expect(
      payloadOf("update.rolled_back", { ...started, reason: "session_lost" }),
    ).toBe(true);
  });
  it("rejects update payloads with unknown fields, free text or oversized values", () => {
    const started = { from: "0.1.0-a", to: "0.1.0-b", updateId: "upd_1" };
    expect(payloadOf("update.started", { ...started, host: "vps" })).toBe(
      false,
    );
    expect(
      payloadOf("update.started", { ...started, to: "x".repeat(65) }),
    ).toBe(false);
    expect(payloadOf("update.started", { ...started, to: "has space" })).toBe(
      false,
    );
    expect(payloadOf("update.done", { to: "0.1.0-b" })).toBe(false);
    expect(
      payloadOf("update.rolled_back", { ...started, reason: "disk is full" }),
    ).toBe(false);
  });
  it("streams the sanitized public kinds and keeps the rest internal", () => {
    expect(
      EVENT_KIND_REGISTRY.filter((entry) => entry.exposure === "public").map(
        (entry) => entry.kind,
      ),
    ).toEqual([
      "admission.refused",
      "approval.requested",
      "approval.resolved",
      "trigger.cancelled",
      "trigger.created",
      "trigger.expired",
      "trigger.failed",
      "trigger.fired",
      "drift.raised",
      "drift.settled",
      "goal.changed",
      "interaction.created",
      "interaction.answered",
      "interaction.cancelled",
      "session.setup.completed",
      "session.teardown.completed",
      "session.activity.changed",
      "session.status.changed",
      "node.started",
      "node.stopping",
      "node.memory.changed",
    ]);
  });
  it("finds a registered kind and nothing else", () => {
    expect(findEventKind("session.stopped")?.source).toBe("session");
    expect(findEventKind("session.unknown")).toBeUndefined();
  });
});

const parses = (value: unknown) =>
  eventsReadParametersSchema.safeParse(value).success;

describe("events.read", () => {
  const cursor = `${EVENT_CURSOR_PREFIX}${"A".repeat(40)}`;
  it("takes a cursor, an event ID or a sequence as its start", () => {
    expect(parses({})).toBe(true);
    expect(parses({ since: cursor })).toBe(true);
    expect(parses({ since: envelope.id })).toBe(true);
    expect(parses({ since: "42" })).toBe(true);
    expect(parses({ since: "0" })).toBe(false);
    expect(parses({ since: "not-a-start" })).toBe(false);
  });

  it("bounds the page size, the kind list and the subject", () => {
    expect(parses({ limit: 100 })).toBe(true);
    expect(parses({ limit: 101 })).toBe(false);
    expect(parses({ limit: 0 })).toBe(false);
    expect(parses({ kinds: [] })).toBe(false);
    expect(parses({ kinds: Array.from({ length: 17 }, () => "a.b") })).toBe(
      false,
    );
    expect(
      parses({
        kinds: ["session.stopped"],
        subject: { id: "s1", type: "session" },
      }),
    ).toBe(true);
    expect(parses({ subject: { id: "s1" } })).toBe(false);
  });

  it("decodes a page, a reset and an invalid cursor, and nothing else", () => {
    const position = { head: "42", method: "events.read", oldest: "1" };
    const results = [
      { ...position, events: [envelope], next: cursor, status: "ok" },
      {
        ...position,
        next: cursor,
        reason: "position_pruned",
        status: "cursor_reset_required",
      },
      { method: "events.read", status: "invalid_cursor" },
    ];
    results.forEach((result) => {
      expect(eventsReadResultSchema.safeParse(result).success).toBe(true);
    });
    [
      { ...position, events: [], status: "ok" },
      {
        ...position,
        next: cursor,
        reason: "invented",
        status: "cursor_reset_required",
      },
      { ...position, events: [], head: "-1", next: cursor, status: "ok" },
    ].forEach((result) => {
      expect(eventsReadResultSchema.safeParse(result).success).toBe(false);
    });
  });
});
