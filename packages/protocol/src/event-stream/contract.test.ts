import { describe, expect, it } from "vitest";

import { MAIA_PROTOCOL_VERSION } from "../envelope/index.js";
import { EVENT_CURSOR_PREFIX } from "../event/index.js";
import { NODE_API_SCHEMA_VERSION } from "../local-node/index.js";

import { eventsWatchFrameSchema, eventsWatchSubscribeSchema } from "./index.js";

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

describe("events.watch", () => {
  const cursor = `${EVENT_CURSOR_PREFIX}${"A".repeat(40)}`;
  const common = {
    correlationId: "message_1",
    operationId: "events.watch",
    protocolVersion: MAIA_PROTOCOL_VERSION,
    schemaVersion: NODE_API_SCHEMA_VERSION,
    streamId: "stream_1",
  } as const;
  const frames = [
    { data: { head: "9", oldest: "1" }, kind: "snapshot", terminal: false },
    {
      data: { events: [envelope], next: cursor },
      kind: "event",
      terminal: false,
    },
    {
      data: { head: "9", next: cursor, oldest: "1" },
      kind: "heartbeat",
      terminal: false,
    },
    {
      data: { next: cursor, reason: "pruned" },
      kind: "gap",
      terminal: true,
    },
    {
      data: { next: cursor, reason: "position_pruned" },
      kind: "reset",
      terminal: true,
    },
  ] as const;

  it("accepts each frame kind and a subscription with the read filter", () => {
    frames.forEach((frame) => {
      expect(
        eventsWatchFrameSchema.safeParse({ ...common, ...frame }).success,
      ).toBe(true);
    });
    expect(
      eventsWatchSubscribeSchema.safeParse({
        authentication: {
          scheme: "maia.node.bearer/v1",
          token: "t".repeat(43),
        },
        kind: "subscribe",
        messageId: "message_1",
        operationId: "events.watch",
        parameters: { kinds: ["session.stopped"], since: cursor },
        protocolVersion: MAIA_PROTOCOL_VERSION,
        schemaVersion: NODE_API_SCHEMA_VERSION,
      }).success,
    ).toBe(true);
  });

  it("rejects an empty event frame, a live gap or reset and an unknown reason", () => {
    [
      { data: { events: [], next: cursor }, kind: "event", terminal: false },
      { ...frames[3], terminal: false },
      { ...frames[4], terminal: false },
      {
        data: { next: cursor, reason: "invented" },
        kind: "gap",
        terminal: true,
      },
    ].forEach((frame) => {
      expect(
        eventsWatchFrameSchema.safeParse({ ...common, ...frame }).success,
      ).toBe(false);
    });
  });
});
