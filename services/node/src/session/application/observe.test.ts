import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect, it } from "vitest";

import type { ExecutorRuntimeService } from "../../harness/conversation/index.js";
import type { RuntimeSessionObservation } from "../../harness/conversation/observation.js";

import { describeRuntime, observeSessions } from "./observe.js";

const live = (
  patch: Partial<RuntimeSessionObservation> = {},
): RuntimeSessionObservation => ({
  observation: {
    activity: {
      declinedRequests: 0,
      eventCount: 7,
      lastEventAt: 20_000,
      lastEventKind: "item/agentMessage/delta",
    },
    process: {
      cpuTimeMilliseconds: 400,
      processCount: 2,
      rssBytes: 1024,
    },
  },
  runtimeThreadId: "thread_01",
  sessionId: "session_codex",
  startedAt: 1000,
  turn: { runtimeTurnId: "codex.turn.1", startedAt: 10_000, turnId: "turn_01" },
  ...patch,
});

const clock = { now: 30_000, stallAfterMilliseconds: 15_000 };

describe("Session observation health", () => {
  it("is working while the turn keeps producing records inside the window", () => {
    const described = describeRuntime(
      { kind: "codex-cli", live: live() },
      clock,
    );
    expect(described.health).toBe("working");
    expect(described.activity.idleMilliseconds).toBe(10_000);
    expect(described.turn).toEqual({
      elapsedMilliseconds: 20_000,
      runtimeTurnId: "codex.turn.1",
      startedAt: "1970-01-01T00:00:10.000Z",
      turnId: "turn_01",
    });
  });

  it("stalls a turn whose runtime has been silent past the window", () => {
    const { observation: _unused, ...silent } = live();
    const described = describeRuntime(
      { kind: "pi", live: silent },
      { ...clock, now: 40_000 },
    );
    expect(described.health).toBe("stalled");
    expect(described.activity).toEqual({
      declinedRequests: 0,
      eventCount: 0,
      idleMilliseconds: 30_000,
    });
    expect(described.process).toBeUndefined();
  });

  it("is idle between turns however long the runtime has been quiet", () => {
    const { turn: _unused, ...between } = live();
    const described = describeRuntime(
      { kind: "claude-code", live: between },
      { ...clock, now: 1_000_000 },
    );
    expect(described.health).toBe("idle");
    expect(described.turn).toBeUndefined();
  });
});

const executor = (
  items: readonly RuntimeSessionObservation[],
): ExecutorRuntimeService => ({
  activateSession: () => Effect.void,
  interruptRunningTurn: () => Effect.succeed({ acknowledged: true }),
  observeSessions: Effect.succeed(items),
  stopSession: () => Effect.succeed(true),
  wakeSession: () => Effect.void,
});

describe("session.observe", () => {
  it("merges every runtime and keeps requested ids that are not live", async () => {
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        yield* TestClock.setTime(30_000);
        return yield* observeSessions(
          {
            executors: (kind) =>
              kind === "codex-cli" ? executor([live()]) : undefined,
          },
          { sessionIds: ["session_parked", "session_codex", "session_parked"] },
        );
      }).pipe(Effect.provide(TestClock.layer())),
    );
    expect(result.observedAt).toBe("1970-01-01T00:00:30.000Z");
    expect(result.stallAfterSeconds).toBe(180);
    expect(result.items.map((item) => item.sessionId)).toEqual([
      "session_parked",
      "session_codex",
    ]);
    expect(result.items[0]?.runtime).toBeUndefined();
    expect(result.items[1]?.runtime?.runtime).toBe("codex-cli");
  });

  it("lists all live Sessions oldest first when no id is given", async () => {
    const result = await Effect.runPromise(
      observeSessions(
        {
          executors: (kind) =>
            kind === "codex-cli"
              ? executor([live({ sessionId: "session_new", startedAt: 5000 })])
              : executor([live({ sessionId: "session_old", startedAt: 100 })]),
        },
        { stallAfterSeconds: 60 },
      ),
    );
    expect(result.items.map((item) => item.sessionId)).toEqual([
      "session_old",
      "session_new",
    ]);
    expect(result.items[0]?.runtime?.runtime).toBe("claude-code");
  });
});
