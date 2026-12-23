import { it } from "@effect/vitest";
import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import {
  type CallerGate,
  CallerOperations,
  OPERATOR_CALLER,
} from "../../runtime/node-api/request/index.js";
import { makeContributorWindow } from "../../session/admission/index.js";

import { type StatusSessions, withContributors } from "./node-status.js";

const GIB = 1024 ** 3;
const host = {
  hostHealth: {
    observedAt: "2026-08-01T12:00:00.000Z",
    pressure: { level: "overloaded", resources: ["cpu", "memory"] } as const,
  },
};
const sessions = (
  cpuTimeMilliseconds: number,
  window: StatusSessions["window"],
): StatusSessions => ({
  record: (sessionId) =>
    sessionId === "s-gone"
      ? Effect.undefined
      : Effect.succeed({
          projectId: "project-1",
          title: `Session ${sessionId}`,
        }),
  usage: Effect.succeed([
    { cpuTimeMilliseconds, rssBytes: 2 * GIB, sessionId: "s-1" },
    { cpuTimeMilliseconds, rssBytes: 3 * GIB, sessionId: "s-gone" },
  ]),
  window,
});

/** Reads twice, five seconds apart, as the given caller. */
const readAs = (gate: CallerGate) =>
  Effect.gen(function* () {
    const window = makeContributorWindow();
    yield* withContributors(sessions(1000, window), host);
    yield* TestClock.adjust("5 seconds");
    return yield* withContributors(sessions(6000, window), host);
  }).pipe(Effect.provideService(CallerOperations, gate));

describe("node.status pressure contributors", () => {
  it.effect(
    "names the measured Sessions whose record it reads to the operator",
    () =>
      Effect.gen(function* () {
        const status = yield* readAs(OPERATOR_CALLER);
        expect(status.hostHealth?.contributors).toEqual([
          {
            cpuPercent: 100,
            projectId: "project-1",
            rssBytes: 2 * GIB,
            sampleWindowMs: 5000,
            sessionId: "s-1",
            title: "Session s-1",
          },
        ]);
      }),
  );

  it.effect(
    "names no Session to a caller that may not list and observe them",
    () =>
      Effect.gen(function* () {
        const listOnly: CallerGate = {
          kind: "role",
          operations: new Set(["node.status", "session.list"]),
          role: "reader",
        };
        const statuses = yield* Effect.forEach(
          [{ kind: "unset" } as const, listOnly],
          readAs,
        );
        expect(statuses).toEqual([host, host]);
      }),
  );
});
