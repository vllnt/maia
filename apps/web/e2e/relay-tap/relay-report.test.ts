import { describe, expect, it } from "vitest";

import {
  type LostTurnInput,
  lostTurnLines,
  relayFailureLine,
  type TurnEvent,
} from "./relay-report.ts";

const START = Date.parse("2026-12-24T10:00:00.000Z");
const stamp = (offsetMs: number) => new Date(START + offsetMs).toISOString();

const event = (
  eventType: string,
  payload: TurnEvent["payload"],
  offsetMs: number,
): TurnEvent => ({ eventType, payload, recordedAt: stamp(offsetMs) });

/** A turn that ran its whole way: accepted at `at`, started 10 ms on, done 120 ms after that. */
const completedTurn = (turnId: string, at: number) => [
  event("turn.queued", { turnId }, at),
  event("turn.dispatching", { turnId }, at + 4),
  event("turn.started", { turnId }, at + 10),
  event("turn.completed", { turnId }, at + 130),
];

const base: LostTurnInput = {
  acked: new Set(),
  expectedTurns: 3,
  final: true,
  minimumAgeMs: 60_000,
  now: START + 600_000,
  seenAt: new Map(),
  streams: [],
};

/** The shape every line of the report has: a prefix and fields from closed sets. */
const FIELDS = {
  failure:
    /^maestro-node\.mjs: relay failure method=(?:DELETE|GET|HEAD|OPTIONS|OTHER|PATCH|POST|PUT) path=(?:\/api\/v1\/[a-z0-9/-]{0,60}|\/other) outcome=(?:[1-5]\d\d|[A-Za-z][A-Za-z_]{1,47}|other) ms=(?:\d{1,9}|-)$/u,
  lost: /^maestro-node\.mjs: (?:lost turn=\d{1,3} state=(?:accepted|completed|failed|none|started|unknown) error=(?:none|other|[a-z][a-z_]{1,47}) to_started_ms=(?:\d{1,9}|-) to_end_ms=(?:\d{1,9}|-) to_frame_ms=(?:\d{1,9}|-) stream=(?:closed|open|unknown)|turns state=unknown)$/u,
};

describe("the lost-turn lines", () => {
  it("names the last state, the error, the gaps and the stream of each lost turn", () => {
    const lines = lostTurnLines({
      ...base,
      acked: new Set([1]),
      events: [
        ...completedTurn("trn_a", 0),
        ...completedTurn("trn_b", 1000),
        event("turn.queued", { turnId: "trn_c" }, 2000),
        event("turn.started", { turnId: "trn_c" }, 2015),
        event(
          "turn.failed",
          {
            failure: { code: "turn_rejected" },
            reason: "runtime_failed",
            turnId: "trn_c",
          },
          2300,
        ),
      ],
      seenAt: new Map([[2, START + 1131]]),
      streams: [{ closedAt: START + 1500, openedAt: START + 500 }],
    });
    expect(lines).toStrictEqual([
      "maestro-node.mjs: lost turn=2 state=completed error=none to_started_ms=10 to_end_ms=120 to_frame_ms=1 stream=open",
      "maestro-node.mjs: lost turn=3 state=failed error=turn_rejected to_started_ms=15 to_end_ms=285 to_frame_ms=- stream=closed",
    ]);
  });

  it("says none for a turn the Node never accepted, only at the end of the run", () => {
    const events = completedTurn("trn_a", 0);
    const input = { ...base, acked: new Set([1]), events };
    expect(lostTurnLines({ ...input, final: false })).toStrictEqual([]);
    expect(lostTurnLines(input)).toStrictEqual([
      "maestro-node.mjs: lost turn=2 state=none error=none to_started_ms=- to_end_ms=- to_frame_ms=- stream=unknown",
      "maestro-node.mjs: lost turn=3 state=none error=none to_started_ms=- to_end_ms=- to_frame_ms=- stream=unknown",
    ]);
  });

  it("leaves a young turn alone until it is old enough", () => {
    const events = [event("turn.queued", { turnId: "trn_a" }, 0)];
    const input = { ...base, events, final: false, now: START + 59_000 };
    expect(lostTurnLines(input)).toStrictEqual([]);
    expect(lostTurnLines({ ...input, now: START + 60_000 })).toStrictEqual([
      "maestro-node.mjs: lost turn=1 state=accepted error=none to_started_ms=- to_end_ms=- to_frame_ms=- stream=closed",
    ]);
  });

  it("says unknown when the Node's events could not be read", () => {
    expect(lostTurnLines({ ...base, final: false })).toStrictEqual([
      "maestro-node.mjs: turns state=unknown",
    ]);
    expect(lostTurnLines({ ...base, expectedTurns: 1 })).toStrictEqual([
      "maestro-node.mjs: lost turn=1 state=unknown error=none to_started_ms=- to_end_ms=- to_frame_ms=- stream=unknown",
    ]);
  });

  it("never prints a word outside its fields, whatever the events and the relay hold", () => {
    const planted = [
      "PLANTED_SECRET",
      "Bearer",
      "Maia-Pairing",
      "ticket=",
      "https://",
    ];
    const hostile = (turnId: string, offsetMs: number): TurnEvent[] => [
      event("turn.queued", { turnId }, offsetMs),
      event(
        "turn.failed",
        {
          failure: { code: "Bearer PLANTED_SECRET\nMaia-Pairing abc" },
          reason: "https://example.com/?ticket=PLANTED_SECRET",
          turnId,
        },
        offsetMs + 5,
      ),
    ];
    const lines = [
      ...lostTurnLines({
        ...base,
        events: [
          ...hostile("trn_PLANTED_SECRET", 0),
          {
            eventType: "turn.queued",
            payload: { turnId: "trn_x" },
            recordedAt: "PLANTED_SECRET",
          },
          event(
            "turn.failed",
            { failure: { code: "x".repeat(500) }, turnId: "trn_x" },
            120,
          ),
        ],
        seenAt: new Map([[1, Number.NaN]]),
        streams: [{ openedAt: Number.NaN }],
      }),
      relayFailureLine({
        method: "post PLANTED_SECRET",
        ms: Number.POSITIVE_INFINITY,
        outcome: "Bearer PLANTED_SECRET",
        path: "/api/v1/operations?ticket=PLANTED_SECRET",
      }),
      relayFailureLine({
        method: "GET",
        ms: 12.7,
        outcome: "504",
        path: "/not-the-api/PLANTED_SECRET",
      }),
    ];
    expect(lines.length).toBeGreaterThan(3);
    lines.forEach((line) => {
      expect(line).toMatch(
        line.includes("relay failure") ? FIELDS.failure : FIELDS.lost,
      );
      planted.forEach((word) => {
        expect(line).not.toContain(word);
      });
    });
  });
});

describe("the relay failure line", () => {
  it("prints the method, the path without its query, the outcome and the milliseconds", () => {
    expect(
      relayFailureLine({
        method: "POST",
        ms: 31_204.4,
        outcome: "504",
        path: "/api/v1/operations?ticket=abc#frag",
      }),
    ).toBe(
      "maestro-node.mjs: relay failure method=POST path=/api/v1/operations outcome=504 ms=31204",
    );
    expect(
      relayFailureLine({
        method: "GET",
        ms: 3,
        outcome: "ECONNRESET",
        path: "/api/v1/observations",
      }),
    ).toBe(
      "maestro-node.mjs: relay failure method=GET path=/api/v1/observations outcome=ECONNRESET ms=3",
    );
  });
});
