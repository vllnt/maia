import { it } from "@effect/vitest";
import { Effect } from "effect";
import { describe, expect } from "vitest";

import type { SessionTriageDatabaseOperations } from "../../storage/triage/index.js";

import {
  isSessionTriageRequest,
  PERSON_ACTOR_ID,
  triageSessionRequest,
  withPersonTriage,
} from "./triage.js";

const UNTIL = "2026-12-08T13:00:00.000Z";

/** Operations that record each call and answer with the method they ran. */
const recordingOperations = () => {
  const calls: { readonly input: unknown; readonly method: string }[] = [];
  const answer = (method: string) => (input: unknown) =>
    Effect.sync(() => {
      calls.push({ input, method });
      return { method } as never;
    });
  const operations: SessionTriageDatabaseOperations = {
    clearSessionSnooze: answer("session.snooze.clear"),
    markSessionRead: answer("session.read.mark"),
    readSessionTriage: (actorId, sessionIds) =>
      Effect.sync(() => {
        calls.push({ input: { actorId, sessionIds }, method: "read" });
        return new Map([
          [
            "session_1",
            { sessionId: "session_1", snoozedUntil: UNTIL, unread: true },
          ],
        ]);
      }),
    setSessionSnooze: answer("session.snooze.set"),
  };
  return { calls, operations };
};

describe("a person's Session triage request", () => {
  it("names the three triage methods and no other", () => {
    expect(isSessionTriageRequest({ method: "session.read.mark" })).toBe(true);
    expect(isSessionTriageRequest({ method: "session.snooze.set" })).toBe(true);
    expect(isSessionTriageRequest({ method: "session.snooze.clear" })).toBe(
      true,
    );
    expect(isSessionTriageRequest({ method: "session.pin" })).toBe(false);
  });

  it.effect(
    "sends each method to its own write as the person, under the request's digest",
    () =>
      Effect.gen(function* () {
        const { calls, operations } = recordingOperations();
        yield* triageSessionRequest(operations, {
          method: "session.snooze.set",
          parameters: {
            commandId: "command_1",
            sessionId: "session_1",
            until: UNTIL,
          },
        });
        yield* triageSessionRequest(operations, {
          method: "session.read.mark",
          parameters: { commandId: "command_2", sessionId: "session_1" },
        });
        expect(calls.map(({ method }) => method)).toEqual([
          "session.snooze.set",
          "session.read.mark",
        ]);
        expect(calls[0]?.input).toMatchObject({
          actorId: PERSON_ACTOR_ID,
          parameters: { until: UNTIL },
          requestDigest: expect.stringMatching(/^[0-9a-f]{64}$/u),
        });
      }),
  );

  it.effect(
    "adds the person's marks to a shown Session and leaves any other answer alone",
    () =>
      Effect.gen(function* () {
        const { calls, operations } = recordingOperations();
        const shown = yield* withPersonTriage(operations, {
          method: "session.show",
          session: { id: "session_1" },
        } as never);
        expect(shown).toMatchObject({
          session: { id: "session_1", snoozedUntil: UNTIL, unread: true },
        });
        expect(shown).not.toHaveProperty("session.sessionId");
        const listed = { items: [], method: "session.list" } as never;
        expect(yield* withPersonTriage(operations, listed)).toBe(listed);
        expect(calls).toEqual([
          {
            input: { actorId: PERSON_ACTOR_ID, sessionIds: ["session_1"] },
            method: "read",
          },
        ]);
      }),
  );
});
