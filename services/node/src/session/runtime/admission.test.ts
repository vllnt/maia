import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import { makeSessionRuntimeAdmission } from "./admission.js";

const mixedSessionIds = [
  "session_codex_1",
  "session_pi_1",
  "session_codex_2",
  "session_pi_2",
  "session_codex_3",
  "session_pi_3",
  "session_codex_4",
  "session_pi_4",
] as const;

describe("mixed runtime session admission", () => {
  it("keeps one global capacity before and after restart", async () => {
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const beforeRestart = yield* makeSessionRuntimeAdmission();
        const admittedBefore = yield* Effect.all(
          mixedSessionIds.map((sessionId) => beforeRestart.admit(sessionId)),
        );
        admittedBefore.forEach((admitted) => {
          expect(admitted).toBe(true);
        });
        const beforeOverflow = yield* Effect.result(
          beforeRestart.admit("session_pi_overflow"),
        );
        yield* Effect.all(
          mixedSessionIds.map((sessionId) => beforeRestart.release(sessionId)),
          { discard: true },
        );

        const afterRestart = yield* makeSessionRuntimeAdmission();
        const admittedAfter = yield* Effect.all(
          mixedSessionIds.map((sessionId) => afterRestart.admit(sessionId)),
        );
        admittedAfter.forEach((admitted) => {
          expect(admitted).toBe(true);
        });
        const afterOverflow = yield* Effect.result(
          afterRestart.admit("session_codex_overflow"),
        );
        return { afterOverflow, beforeOverflow };
      }),
    );

    expect(result.beforeOverflow).toMatchObject({
      _tag: "Failure",
      failure: { code: "saturated" },
    });
    expect(result.afterOverflow).toMatchObject({
      _tag: "Failure",
      failure: { code: "saturated" },
    });
  });

  it("runs the release hook after the slot is free, once per release", async () => {
    const released: string[] = [];
    const readmitted = await Effect.runPromise(
      Effect.gen(function* () {
        const admission = yield* makeSessionRuntimeAdmission({
          afterRelease: (sessionId) =>
            Effect.sync(() => {
              released.push(sessionId);
            }),
        });
        yield* admission.admit("session_a");
        expect(released).toEqual([]);
        yield* admission.release("session_a");
        return yield* admission.admit("session_a");
      }),
    );
    expect(released).toEqual(["session_a"]);
    expect(readmitted).toBe(true);
  });
});
