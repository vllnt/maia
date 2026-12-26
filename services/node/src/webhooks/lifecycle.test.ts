import type { DatabaseSync } from "node:sqlite";

import { beforeEach, describe, expect, it } from "vitest";

import { listAggregateEvents, pruneOldest } from "../events/index.js";
import { makeSessionTestDatabase } from "../testing/database/index.js";

import { makeRefusalLimiter } from "./database-operations.js";
import {
  appendAdmissionRefused,
  appendMemoryChanged,
  appendNodeStarted,
  appendNodeStopping,
  appendUpdateDone,
} from "./lifecycle.js";

const at = "2026-11-03T10:00:00.000Z";
const updateId = "a".repeat(32);

const eventsOf = (database: DatabaseSync, type: string, id: string) =>
  listAggregateEvents(database, {
    afterAggregateSequence: "0",
    aggregateId: id,
    aggregateType: type,
    limit: 20,
  }).map((event) => ({
    kind: event.eventType,
    payload: JSON.parse(event.payloadJson) as unknown,
  }));

let database: DatabaseSync;
beforeEach(() => {
  database = makeSessionTestDatabase();
});

describe("node lifecycle events", () => {
  it("reports a first start and a start after a stop as clean", () => {
    appendNodeStarted(database, at);
    appendNodeStopping(database, { reason: "stop", recordedAt: at });
    appendNodeStarted(database, at);
    expect(eventsOf(database, "node", "node")).toEqual([
      { kind: "node.started", payload: { previousShutdown: "clean" } },
      { kind: "node.stopping", payload: { reason: "stop" } },
      { kind: "node.started", payload: { previousShutdown: "clean" } },
    ]);
  });

  it("reports a start after a start with no stop as unclean", () => {
    appendNodeStarted(database, at);
    appendNodeStarted(database, at);
    expect(eventsOf(database, "node", "node")[1]).toEqual({
      kind: "node.started",
      payload: { previousShutdown: "unclean" },
    });
  });

  it("reports a stop after a prune deleted the run's events as clean", () => {
    appendNodeStarted(database, at);
    appendNodeStopping(database, { reason: "stop", recordedAt: at });
    appendUpdateDone(database, { recordedAt: at, to: "1.0.0", updateId });
    expect(
      pruneOldest(database, {
        cutoffMs: Date.parse(at) + 1,
        limit: 2,
        maxBytes: Number.MAX_SAFE_INTEGER,
      }).deleted,
    ).toBe(2);
    appendNodeStarted(database, at);
    expect(eventsOf(database, "node", "node")).toEqual([
      { kind: "node.started", payload: { previousShutdown: "clean" } },
    ]);
  });

  it("reports a crash after a prune deleted the run's start as unclean", () => {
    appendNodeStarted(database, at);
    appendUpdateDone(database, { recordedAt: at, to: "1.0.0", updateId });
    expect(
      pruneOldest(database, {
        cutoffMs: Date.parse(at) + 1,
        limit: 1,
        maxBytes: Number.MAX_SAFE_INTEGER,
      }).deleted,
    ).toBe(1);
    appendNodeStarted(database, at);
    expect(eventsOf(database, "node", "node")).toEqual([
      { kind: "node.started", payload: { previousShutdown: "unclean" } },
    ]);
  });

  it("journals a memory crossing on its own subject, so an unclean shutdown still shows", () => {
    const crossing = {
      availablePercent: 8.5,
      level: "refuse",
      previousLevel: "warn",
      thresholdPercent: 10,
    };
    appendNodeStarted(database, at);
    appendMemoryChanged(database, { ...crossing, recordedAt: at });
    appendNodeStarted(database, at);
    expect(eventsOf(database, "node", "memory")).toEqual([
      { kind: "node.memory.changed", payload: crossing },
    ]);
    expect(eventsOf(database, "node", "node")[1]).toEqual({
      kind: "node.started",
      payload: { previousShutdown: "unclean" },
    });
  });

  it("rejects a memory crossing whose payload breaks the registered schema", () => {
    expect(() => {
      appendMemoryChanged(database, {
        availablePercent: 8,
        level: "critical",
        previousLevel: "warn",
        recordedAt: at,
        thresholdPercent: 10,
      });
    }).toThrow();
  });

  it("journals update.done once per update ID", () => {
    expect(
      appendUpdateDone(database, {
        recordedAt: at,
        to: "1.2.3-canary.4",
        updateId,
      }),
    ).toBe(true);
    expect(
      appendUpdateDone(database, {
        recordedAt: at,
        to: "1.2.3-canary.4",
        updateId,
      }),
    ).toBe(false);
    expect(eventsOf(database, "update", updateId)).toEqual([
      {
        kind: "update.done",
        payload: { to: "1.2.3-canary.4", updateId },
      },
    ]);
  });

  it("journals an admission refusal as class codes only", () => {
    appendAdmissionRefused(database, {
      reasonClass: "saturated",
      recordedAt: at,
      scope: "session.headroom",
    });
    expect(eventsOf(database, "admission", "admission")).toEqual([
      {
        kind: "admission.refused",
        payload: { reasonClass: "saturated", scope: "session.headroom" },
      },
    ]);
  });

  it("counts the refusals a window merges and reports them on the next row", () => {
    const limit = makeRefusalLimiter();
    expect(limit("session.capacity", "2026-11-03T10:00:00.000Z")).toEqual({});
    expect(
      limit("session.capacity", "2026-11-03T10:00:10.000Z"),
    ).toBeUndefined();
    expect(
      limit("session.capacity", "2026-11-03T10:00:20.000Z"),
    ).toBeUndefined();
    expect(limit("session.headroom", "2026-11-03T10:00:21.000Z")).toEqual({});
    expect(limit("session.capacity", "2026-11-03T10:01:01.000Z")).toEqual({
      droppedSinceLast: 2,
    });
  });

  it("journals the dropped count and the Session of a refusal", () => {
    appendAdmissionRefused(database, {
      droppedSinceLast: 2,
      reasonClass: "saturated",
      recordedAt: at,
      scope: "session.capacity",
      sessionId: "session_1",
    });
    expect(eventsOf(database, "admission", "admission")).toEqual([
      {
        kind: "admission.refused",
        payload: {
          droppedSinceLast: 2,
          reasonClass: "saturated",
          scope: "session.capacity",
          sessionId: "session_1",
        },
      },
    ]);
  });
});
