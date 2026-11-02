import { it as effectIt } from "@effect/vitest";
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
  effectIt.effect(
    "applies a configured cap to concurrent admissions and releases",
    () =>
      Effect.gen(function* () {
        const admission = yield* makeSessionRuntimeAdmission({
          maximumActiveSessions: 12,
        });
        const results = yield* Effect.all(
          Array.from({ length: 13 }, (_, index) =>
            Effect.result(admission.admit(`session_${String(index)}`)),
          ),
          { concurrency: "unbounded" },
        );
        expect(results.filter((r) => r._tag === "Success")).toHaveLength(12);
        expect(results.filter((r) => r._tag === "Failure")).toMatchObject([
          { failure: { code: "saturated" } },
        ]);
        expect((yield* admission.activeSessions).size).toBe(12);
        expect(yield* admission.admit("session_0")).toBe(false);
        yield* admission.release("session_0");
        expect(yield* admission.admit("session_next")).toBe(true);
      }),
  );
  effectIt.effect(
    "restores exact persisted Sessions above a lowered cap and blocks new work",
    () =>
      Effect.gen(function* () {
        const accepted = Array.from(
          { length: 12 },
          (_, index) => `restored_${String(index)}`,
        );
        const admission = yield* makeSessionRuntimeAdmission({
          maximumActiveSessions: 8,
          previouslyAdmittedSessions: new Set(accepted),
        });
        yield* Effect.forEach(accepted, admission.admit);
        expect((yield* admission.activeSessions).size).toBe(12);
        expect(
          yield* Effect.flip(admission.admit("new_session")),
        ).toMatchObject({ code: "saturated" });
        yield* Effect.forEach(accepted.slice(0, 4), admission.release);
        expect(
          yield* Effect.flip(admission.admit("new_session")),
        ).toMatchObject({ code: "saturated" });
        // Releasing a recovered Session consumes its exemption.
        expect(
          yield* Effect.flip(admission.admit(accepted[0] ?? "")),
        ).toMatchObject({ code: "saturated" });
        yield* admission.release(accepted[4] ?? "");
        expect(yield* admission.admit("new_session")).toBe(true);
      }),
  );
  effectIt.effect("removes an unused recovery exemption when released", () =>
    Effect.gen(function* () {
      const admission = yield* makeSessionRuntimeAdmission({
        maximumActiveSessions: 1,
        previouslyAdmittedSessions: new Set(["persisted"]),
      });
      yield* admission.release("persisted");
      yield* admission.admit("current");
      expect(yield* Effect.flip(admission.admit("persisted"))).toMatchObject({
        code: "saturated",
      });
    }),
  );
  effectIt.effect("never restores beyond the hard supported bound", () =>
    Effect.gen(function* () {
      const accepted = Array.from(
        { length: 65 },
        (_, index) => `restored_${String(index)}`,
      );
      const admission = yield* makeSessionRuntimeAdmission({
        maximumActiveSessions: 64,
        previouslyAdmittedSessions: new Set(accepted),
      });
      yield* Effect.forEach(accepted.slice(0, 64), admission.admit);
      expect(
        yield* Effect.flip(admission.admit(accepted[64] ?? "")),
      ).toMatchObject({ code: "saturated" });
      expect((yield* admission.activeSessions).size).toBe(64);
    }),
  );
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
