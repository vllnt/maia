import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import {
  createConnection,
  FAIL_MARKER,
  HANG_MARKER,
  pollUntil,
  registerWorkspace,
  sessionRequest,
  sessionRevision,
  startExecutorSession,
  type Swarm,
  turnRequest,
  unique,
  waitAnyTurn,
  withSwarm,
} from "../testing/swarm.js";

import { list, observe } from "./testing/attention-fixture.js";

const sendTurn = (swarm: Swarm, sessionId: string, text: string) =>
  Effect.gen(function* () {
    const sent = yield* turnRequest(swarm, {
      method: "turn.send",
      parameters: {
        commandId: unique("command_turn"),
        expectedRevision: yield* sessionRevision(swarm, sessionId),
        input: { text, type: "text" },
        sessionId,
      },
    });
    if (sent.method !== "turn.send") return yield* Effect.die("turn.send");
    const settled = yield* waitAnyTurn(swarm, [sent.turn.id]);
    return settled.turns[0]?.state;
  });

describe("session attention for a running Session whose last turn failed", () => {
  it("flags the failed turn until a later turn completes", async () => {
    const outcome = await withSwarm((swarm) =>
      Effect.gen(function* () {
        const { projectId, workspaceId } = yield* registerWorkspace(
          swarm,
          unique("attention"),
        );
        const connectionId = yield* createConnection(
          swarm,
          "claude-code",
          projectId,
        );
        const [worker, quiet] = yield* Effect.all([
          startExecutorSession(swarm, { connectionId, workspaceId }),
          startExecutorSession(swarm, { connectionId, workspaceId }),
        ]);
        yield* sendTurn(swarm, quiet, "Read the README.");
        const failedTurn = yield* sendTurn(
          swarm,
          worker,
          `Build ${FAIL_MARKER}`,
        );
        const state = (yield* swarm.database.showSession(worker)).session.state;
        const failed = {
          listed: yield* list(swarm, { attention: true }),
          observed: yield* observe(swarm, [worker, quiet]),
        };
        const nextTurn = yield* sendTurn(swarm, worker, "Build again.");
        return {
          after: {
            listed: yield* list(swarm, { attention: true }),
            observed: yield* observe(swarm, [worker, quiet]),
          },
          failed,
          ids: { quiet, worker },
          states: [state, failedTurn, nextTurn],
        };
      }),
    );
    const { quiet, worker } = outcome.ids;
    expect(outcome.states).toEqual(["running", "outcome-unknown", "completed"]);
    expect(outcome.failed.observed).toEqual({
      [quiet]: undefined,
      [worker]: "turn_failed",
    });
    expect(outcome.failed.listed).toEqual({
      attention: { [worker]: "turn_failed" },
      ids: [worker],
      more: false,
    });
    expect(outcome.after.observed).toEqual({
      [quiet]: undefined,
      [worker]: undefined,
    });
    expect(outcome.after.listed.ids).toEqual([]);
  });
});

const turnState = (swarm: Swarm, turnId: string) =>
  Effect.map(swarm.database.showTurn(turnId), ({ turn }) => turn.state);

const sendHanging = (swarm: Swarm, sessionId: string) =>
  Effect.gen(function* () {
    const sent = yield* turnRequest(swarm, {
      method: "turn.send",
      parameters: {
        commandId: unique("command_turn"),
        expectedRevision: yield* sessionRevision(swarm, sessionId),
        input: { text: `Wait ${HANG_MARKER}`, type: "text" },
        sessionId,
      },
    });
    if (sent.method !== "turn.send") return yield* Effect.die("turn.send");
    yield* pollUntil(
      turnState(swarm, sent.turn.id),
      (state) => state === "running",
    );
    return sent.turn.id;
  });

const lifecycle = (
  swarm: Swarm,
  method: "session.resume" | "session.stop",
  sessionId: string,
) =>
  Effect.gen(function* () {
    yield* sessionRequest(swarm, {
      method,
      parameters: {
        commandId: unique(`command_${method}`),
        expectedRevision: yield* sessionRevision(swarm, sessionId),
        sessionId,
      },
    });
    yield* pollUntil(
      swarm.database.showSession(sessionId),
      ({ session }) =>
        session.state === (method === "session.stop" ? "stopped" : "running"),
    );
  });

describe("turn_failed attention ignores turns a person ended", () => {
  it("raises nothing for a turn a stop cut off, after the Session resumes", async () => {
    const outcome = await withSwarm((swarm) =>
      Effect.gen(function* () {
        const { projectId, workspaceId } = yield* registerWorkspace(
          swarm,
          unique("attention"),
        );
        const connectionId = yield* createConnection(
          swarm,
          "claude-code",
          projectId,
        );
        const worker = yield* startExecutorSession(swarm, {
          connectionId,
          workspaceId,
        });
        const cut = yield* sendHanging(swarm, worker);
        yield* lifecycle(swarm, "session.stop", worker);
        const stopped = yield* observe(swarm, [worker]);
        yield* lifecycle(swarm, "session.resume", worker);
        const resumed = {
          listed: yield* list(swarm, { attention: true }),
          observed: yield* observe(swarm, [worker]),
        };
        const failed = yield* sendTurn(swarm, worker, `Build ${FAIL_MARKER}`);
        return {
          afterFailure: yield* observe(swarm, [worker]),
          cut: yield* turnState(swarm, cut),
          failed,
          resumed,
          stopped,
          worker,
        };
      }),
    );
    const { afterFailure, cut, failed, resumed, stopped, worker } = outcome;
    expect(cut).toBe("outcome-unknown");
    expect(stopped).toEqual({ [worker]: undefined });
    expect(resumed.observed).toEqual({ [worker]: undefined });
    expect(resumed.listed.ids).toEqual([]);
    expect(failed).toBe("outcome-unknown");
    expect(afterFailure).toEqual({ [worker]: "turn_failed" });
  });

  it("raises nothing for a Session that stopped after its last turn failed", async () => {
    const outcome = await withSwarm((swarm) =>
      Effect.gen(function* () {
        const { projectId, workspaceId } = yield* registerWorkspace(
          swarm,
          unique("attention"),
        );
        const connectionId = yield* createConnection(
          swarm,
          "claude-code",
          projectId,
        );
        const stopped = yield* startExecutorSession(swarm, {
          connectionId,
          workspaceId,
        });
        yield* sendTurn(swarm, stopped, `Build ${FAIL_MARKER}`);
        const beforeStop = yield* observe(swarm, [stopped]);
        yield* lifecycle(swarm, "session.stop", stopped);
        const afterStop = yield* observe(swarm, [stopped]);
        yield* lifecycle(swarm, "session.resume", stopped);
        return {
          afterStop,
          beforeStop,
          resumed: yield* observe(swarm, [stopped]),
          stopped,
        };
      }),
    );
    const { afterStop, beforeStop, resumed, stopped } = outcome;
    expect(beforeStop).toEqual({ [stopped]: "turn_failed" });
    expect(afterStop).toEqual({ [stopped]: undefined });
    expect(resumed).toEqual({ [stopped]: undefined });
  });
});
