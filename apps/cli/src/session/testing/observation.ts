import type { SessionObserveResult } from "@maiaos/sdk";

export const observed: SessionObserveResult = {
  items: [
    {
      attention: "stalled",
      runtime: {
        activity: {
          declinedRequests: 1,
          eventCount: 42,
          idleMilliseconds: 245_000,
          lastEventAt: "2026-09-29T20:41:03.000Z",
          lastEventKind: "item/started:commandExecution",
        },
        health: "stalled",
        process: { cpuTimeMilliseconds: 1500, rssBytes: 209_715_200 },
        runtime: "codex-cli",
        runtimeThreadId: "thread_01",
        startedAt: "2026-09-29T20:40:00.000Z",
        turn: {
          elapsedMilliseconds: 260_000,
          runtimeTurnId: "codex.turn.1",
          startedAt: "2026-09-29T20:40:48.000Z",
          turnId: "turn_01",
        },
      },
      sessionId: "session_live",
    },
    { sessionId: "session_parked" },
  ],
  method: "session.observe",
  observedAt: "2026-09-29T20:45:08.000Z",
  stallAfterSeconds: 180,
};
