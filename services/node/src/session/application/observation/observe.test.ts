import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect, it } from "vitest";

import type {
  ExecutorRuntimeService,
  RuntimeSessionObservation,
} from "../../../harness/conversation/index.js";
import {
  steerUnsupported,
  testExecutorRegistry,
} from "../../../testing/fake-runtimes/index.js";

import {
  describeRuntime,
  listSessionsWithAttention,
  observeSessions,
  sessionAttention,
  type SessionAttentionFacts,
  type SessionListServices,
} from "./observe.js";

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
  steerRunningTurn: steerUnsupported,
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
            executors: testExecutorRegistry({
              ["codex-cli"]: executor([live()]),
            }),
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
          executors: testExecutorRegistry({
            ["claude-code"]: executor([
              live({ sessionId: "session_old", startedAt: 100 }),
            ]),
            ["codex-cli"]: executor([
              live({ sessionId: "session_new", startedAt: 5000 }),
            ]),
          }),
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

const facts = (
  state: SessionAttentionFacts["state"],
  patch: Partial<SessionAttentionFacts> = {},
): SessionAttentionFacts => ({
  lastTurnFailed: false,
  openQuestion: false,
  settledUnreviewed: false,
  state,
  ...patch,
});

describe("Session attention", () => {
  it("matches every Session state, most urgent first", () => {
    const byState: readonly (readonly [
      SessionAttentionFacts["state"],
      string | undefined,
    ])[] = [
      ["failed", "failed"],
      ["idle", undefined],
      ["interrupted", undefined],
      ["recovering", undefined],
      ["running", undefined],
      ["starting", undefined],
      ["stopped", undefined],
      ["stopping", undefined],
      ["waiting-approval", "approval_pending"],
    ];
    byState.forEach(([state, expected]) => {
      expect(sessionAttention(facts(state))).toBe(expected);
    });
    expect(sessionAttention(facts("running"), "stalled")).toBe("stalled");
    expect(sessionAttention(facts("running"), "working")).toBeUndefined();
    expect(
      sessionAttention(facts("running", { openQuestion: true }), "stalled"),
    ).toBe("question");
    expect(
      sessionAttention(
        facts("running", { settledUnreviewed: true }),
        "stalled",
      ),
    ).toBe("stalled");
    expect(
      sessionAttention(
        facts("running", { lastTurnFailed: true, settledUnreviewed: true }),
        "stalled",
      ),
    ).toBe("turn_failed");
    expect(
      sessionAttention(
        facts("running", { lastTurnFailed: true, openQuestion: true }),
      ),
    ).toBe("question");
    expect(
      sessionAttention(facts("stopped", { settledUnreviewed: true })),
    ).toBe("settled_unreviewed");
    expect(
      sessionAttention(
        facts("failed", { openQuestion: true, settledUnreviewed: true }),
      ),
    ).toBe("failed");
    expect(
      sessionAttention(facts("waiting-approval", { openQuestion: true })),
    ).toBe("approval_pending");
    expect(sessionAttention(undefined, "stalled")).toBe("stalled");
    expect(sessionAttention(undefined, "working")).toBeUndefined();
  });

  it("adds attention to live and parked Sessions from the durable facts", async () => {
    const asked: string[][] = [];
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        yield* TestClock.setTime(1_000_000);
        return yield* observeSessions(
          {
            attention: (sessionIds) =>
              Effect.sync(() => {
                asked.push([...sessionIds]);
                return new Map([
                  ["session_codex", facts("running")],
                  [
                    "session_done",
                    facts("running", { settledUnreviewed: true }),
                  ],
                  ["session_failed", facts("failed")],
                ]);
              }),
            executors: testExecutorRegistry({
              ["codex-cli"]: executor([live()]),
            }),
          },
          {
            sessionIds: ["session_codex", "session_failed", "session_done"],
            stallAfterSeconds: 60,
          },
        );
      }).pipe(Effect.provide(TestClock.layer())),
    );
    expect(asked).toEqual([
      ["session_codex", "session_failed", "session_done"],
    ]);
    expect(
      result.items.map((item) => [item.sessionId, item.attention]),
    ).toEqual([
      ["session_codex", "stalled"],
      ["session_failed", "failed"],
      ["session_done", "settled_unreviewed"],
    ]);
  });
});

const listed = (id: string, state: SessionAttentionFacts["state"]) => ({
  createdAt: "2026-10-02T00:00:00.000Z",
  id,
  projectId: "project_alpha",
  revision: "2",
  schemaVersion: 4 as const,
  state,
  updatedAt: "2026-10-02T00:00:00.000Z",
  workspaceId: "workspace_alpha",
  workspaceRevision: "1",
});

describe("session.list attention", () => {
  it("passes live stalls to the filter and names each listed Session that needs a person", async () => {
    const contexts: unknown[] = [];
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        yield* TestClock.setTime(1_000_000);
        return yield* listSessionsWithAttention(
          {
            attention: () =>
              Effect.succeed(
                new Map([
                  ["session_codex", facts("running")],
                  ["session_quiet", facts("idle")],
                ]),
              ),
            executors: testExecutorRegistry({
              ["codex-cli"]: executor([live()]),
            }),
            heldTasks: () => Effect.succeed(new Map()),
            listSessions: (_parameters, context) =>
              Effect.sync(() => {
                contexts.push(context);
                return {
                  items: [
                    listed("session_codex", "running"),
                    listed("session_quiet", "idle"),
                  ],
                  method: "session.list" as const,
                };
              }),
          },
          { afterCursor: "0", attention: true, limit: 10 },
        );
      }).pipe(Effect.provide(TestClock.layer())),
    );
    expect(contexts).toEqual([
      {
        now: "1970-01-01T00:16:40.000Z",
        stalledSessionIds: ["session_codex"],
      },
    ]);
    expect(result.attention).toEqual([
      { attention: "stalled", sessionId: "session_codex" },
    ]);
    expect(result.goals).toBeUndefined();
  });

  it("carries the open goal of each listed Session that has one, asking for the listed ids", async () => {
    const asked: (readonly string[])[] = [];
    const list = (goals?: SessionListServices["goals"]) =>
      Effect.runPromise(
        listSessionsWithAttention(
          {
            executors: testExecutorRegistry({}),
            ...(goals === undefined ? {} : { goals }),
            heldTasks: () => Effect.succeed(new Map()),
            listSessions: () =>
              Effect.succeed({
                items: [
                  listed("session_codex", "running"),
                  listed("session_quiet", "idle"),
                ],
                method: "session.list" as const,
              }),
          },
          { afterCursor: "0", limit: 10 },
        ).pipe(Effect.provide(TestClock.layer())),
      );
    const goal = {
      sessionId: "session_quiet",
      state: "active" as const,
      text: "Ship it.",
    };
    const result = await list((ids) =>
      Effect.sync(() => {
        asked.push(ids);
        return [goal];
      }),
    );
    expect(asked).toEqual([["session_codex", "session_quiet"]]);
    expect(result.goals).toEqual([goal]);
    const unread = await list();
    expect(unread.goals).toBeUndefined();
  });
});
