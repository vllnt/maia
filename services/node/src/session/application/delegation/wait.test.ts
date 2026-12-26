import { it } from "@effect/vitest";
import { type Session, sessionSchema } from "@maiaos/protocol";
import { Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import { makeNodeRuntimeError } from "../../../runtime/errors/index.js";

import { waitSession } from "./wait.js";

const sessionIn = (
  state: Session["state"],
  activity?: Session["activity"],
): Session =>
  sessionSchema.parse({
    ...(activity === undefined ? {} : { activity }),
    createdAt: "2026-10-31T08:00:00.000Z",
    id: "session_wait",
    projectId: "project_wait",
    revision: "3",
    schemaVersion: 4,
    state,
    updatedAt: "2026-10-31T08:00:00.000Z",
    workspaceId: "workspace_wait",
    workspaceRevision: "1",
  });

const makeSession = (initial?: Session["state"]) => {
  let current = initial;
  return {
    database: {
      showSession: (sessionId: string) =>
        sessionId !== "session_wait" || current === undefined
          ? Effect.fail(
              makeNodeRuntimeError("resource_not_found", "No such Session."),
            )
          : Effect.succeed({
              method: "session.show" as const,
              session: sessionIn(current),
            }),
    },
    move: (state: Session["state"]) =>
      Effect.sync(() => {
        current = state;
      }),
  };
};

const parameters = (waitMilliseconds: number) =>
  ({
    sessionId: "session_wait",
    states: ["idle", "failed"],
    waitMilliseconds,
  }) as const;

describe("session.wait", () => {
  it.effect("returns at once when the Session is already in the state", () =>
    Effect.gen(function* () {
      const result = yield* waitSession(
        makeSession("idle").database,
        parameters(4000),
      );
      expect(result).toEqual({
        method: "session.wait",
        satisfied: true,
        session: sessionIn("idle"),
      });
    }),
  );

  it.effect("returns when the Session is in any one of the named states", () =>
    Effect.gen(function* () {
      const result = yield* waitSession(
        makeSession("failed").database,
        parameters(4000),
      );
      expect(result.satisfied).toBe(true);
      expect(result.session.state).toBe("failed");
    }),
  );

  it.effect("holds until the Session reaches the state", () =>
    Effect.gen(function* () {
      const target = makeSession("running");
      const fiber = yield* Effect.forkChild(
        waitSession(target.database, parameters(4000)),
      );
      yield* TestClock.adjust("400 millis");
      expect(fiber.pollUnsafe()).toBeUndefined();
      yield* target.move("idle");
      yield* TestClock.adjust("200 millis");
      const result = yield* Fiber.join(fiber);
      expect(result.satisfied).toBe(true);
      expect(result.session.state).toBe("idle");
    }),
  );

  it.effect("returns unsatisfied with the current state at its deadline", () =>
    Effect.gen(function* () {
      const fiber = yield* Effect.forkChild(
        waitSession(makeSession("running").database, parameters(1000)),
      );
      yield* TestClock.adjust("1 second");
      const result = yield* Fiber.join(fiber);
      expect(result.satisfied).toBe(false);
      expect(result.session.state).toBe("running");
    }),
  );

  it.effect("fails on an unknown Session instead of waiting", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(
        waitSession(makeSession().database, parameters(1000)),
      );
      expect(error.code).toBe("resource_not_found");
    }),
  );

  it.effect("releases the watch when interrupted", () =>
    Effect.gen(function* () {
      let reads = 0;
      const database = {
        showSession: () =>
          Effect.sync(() => {
            reads += 1;
            return {
              method: "session.show" as const,
              session: sessionIn("running"),
            };
          }),
      };
      const fiber = yield* Effect.forkChild(
        waitSession(database, parameters(4000)),
      );
      yield* TestClock.adjust("200 millis");
      yield* Fiber.interrupt(fiber);
      const seen = reads;
      yield* TestClock.adjust("2 seconds");
      expect(reads).toBe(seen);
    }),
  );

  it.effect("returns when the Session is in one of the named activities", () =>
    Effect.gen(function* () {
      const database = {
        showSession: () =>
          Effect.succeed({
            method: "session.show" as const,
            session: sessionIn("running", "idle"),
          }),
      };
      const hit = yield* waitSession(database, {
        activities: ["idle", "stopped"],
        sessionId: "session_wait",
        waitMilliseconds: 4000,
      });
      expect(hit.satisfied).toBe(true);
      const miss = yield* Effect.forkChild(
        waitSession(database, {
          activities: ["working"],
          sessionId: "session_wait",
          waitMilliseconds: 1000,
        }),
      );
      yield* TestClock.adjust("1 second");
      const result = yield* Fiber.join(miss);
      expect(result.satisfied).toBe(false);
    }),
  );
});
