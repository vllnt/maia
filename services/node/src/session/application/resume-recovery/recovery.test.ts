import { it } from "@effect/vitest";
import { Effect, Ref, Result } from "effect";
import { describe, expect } from "vitest";

import { makeNodeRuntimeError } from "../../../runtime/errors/index.js";
import type { SessionLaunchGate } from "../../runtime/index.js";

import { openResumeRecovery } from "./recovery.js";

const recovering = [{ sessionId: "s1", updatedAt: "cycle_1" }];

/** A database whose launch gate ends `ended` launches per cancel. */
const fakeDatabase = (options: {
  readonly ended: number;
  readonly held?: boolean;
}) => {
  const launches: SessionLaunchGate = {
    cancel: (_sessionId, unwanted) => unwanted.pipe(Effect.as(options.ended)),
    run: () => Effect.void,
  };
  return {
    inPlaceSwitch: {
      refuseHeld: () =>
        options.held === true
          ? Effect.fail(makeNodeRuntimeError("storage_conflict", "held", true))
          : Effect.void,
    },
    launches,
    listSessionActivations: () => Effect.succeed(recovering),
    showSession: () =>
      Effect.succeed({ session: { state: "recovering" as const } }),
  };
};

/** Opens a resume, cancels its launches, fails it, and counts restores scheduled. */
const failedResume = (database: ReturnType<typeof fakeDatabase>) =>
  Effect.gen(function* () {
    const scheduled = yield* Ref.make(0);
    const recovery = yield* openResumeRecovery(
      database,
      "s1",
      Ref.update(scheduled, (count) => count + 1),
    );
    const failure = recovery.launches
      .cancel("s1", Effect.succeed(true))
      .pipe(Effect.andThen(Effect.fail("lost")));
    yield* Effect.result(recovery.restoreOnError(failure));
    return yield* Ref.get(scheduled);
  });

describe("a resume's recovery restore", () => {
  it.effect("refuses retryably while a switch holds the fence", () =>
    Effect.gen(function* () {
      const opened = yield* Effect.result(
        openResumeRecovery(
          fakeDatabase({ ended: 0, held: true }),
          "s1",
          Effect.void,
        ),
      );
      expect(Result.isFailure(opened)).toBe(true);
    }),
  );

  it.effect("schedules the recovery again once its cancel ended a launch", () =>
    Effect.gen(function* () {
      expect(yield* failedResume(fakeDatabase({ ended: 1 }))).toBe(1);
    }),
  );

  it.effect("schedules nothing when its cancel ended no launch", () =>
    Effect.gen(function* () {
      expect(yield* failedResume(fakeDatabase({ ended: 0 }))).toBe(0);
    }),
  );
});
