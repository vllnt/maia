import { Deferred, Effect, Fiber } from "effect";
import { describe, expect, it } from "vitest";

import { makeSessionLaunchGate } from "./launch-gate.js";

describe("the Session launch gate", () => {
  it("cancels the launches of one Session and waits for their end", async () => {
    const gate = makeSessionLaunchGate();
    const log: string[] = [];
    await Effect.runPromise(
      Effect.gen(function* () {
        const entered = yield* Deferred.make<true>();
        const others = yield* Deferred.make<true>();
        const launch = yield* Effect.forkChild(
          gate.run(
            "session_a",
            Deferred.succeed(entered, true).pipe(
              Effect.andThen(Effect.never),
              Effect.ensuring(
                Effect.sync(() => {
                  log.push("ended");
                }),
              ),
            ),
          ),
        );
        const other = yield* Effect.forkChild(
          gate.run(
            "session_b",
            Deferred.await(others).pipe(
              Effect.andThen(
                Effect.sync(() => {
                  log.push("other finished");
                }),
              ),
            ),
          ),
        );
        yield* Deferred.await(entered);
        yield* gate.cancel("session_a", Effect.succeed(true));
        log.push("cancelled");
        yield* Fiber.join(launch);
        yield* Deferred.succeed(others, true);
        yield* Fiber.join(other);
      }),
    );
    expect(log).toEqual(["ended", "cancelled", "other finished"]);
  });

  it("answers a launch's own failure and success, and forgets it", async () => {
    const gate = makeSessionLaunchGate();
    const failure = await Effect.runPromise(
      Effect.flip(gate.run("session_a", Effect.fail("refused"))),
    );
    expect(failure).toBe("refused");
    await Effect.runPromise(gate.run("session_a", Effect.succeed("done")));
    await Effect.runPromise(gate.cancel("session_a", Effect.succeed(true)));
  });

  it("leaves a launch alone when the Session is wanted again", async () => {
    const gate = makeSessionLaunchGate();
    const finished: string[] = [];
    await Effect.runPromise(
      Effect.gen(function* () {
        const entered = yield* Deferred.make<true>();
        const release = yield* Deferred.make<true>();
        const launch = yield* Effect.forkChild(
          gate.run(
            "session_a",
            Deferred.succeed(entered, true).pipe(
              Effect.andThen(Deferred.await(release)),
              Effect.andThen(
                Effect.sync(() => {
                  finished.push("session_a");
                }),
              ),
            ),
          ),
        );
        yield* Deferred.await(entered);
        yield* gate.cancel("session_a", Effect.succeed(false));
        yield* Deferred.succeed(release, true);
        yield* Fiber.join(launch);
      }),
    );
    expect(finished).toEqual(["session_a"]);
  });

  it("cancels a launch that began after an earlier cancel", async () => {
    const gate = makeSessionLaunchGate();
    await Effect.runPromise(
      Effect.gen(function* () {
        yield* gate.cancel("session_a", Effect.succeed(true));
        const entered = yield* Deferred.make<true>();
        const launch = yield* Effect.forkChild(
          gate.run(
            "session_a",
            Deferred.succeed(entered, true).pipe(Effect.andThen(Effect.never)),
          ),
        );
        yield* Deferred.await(entered);
        yield* gate.cancel("session_a", Effect.succeed(true));
        yield* Fiber.join(launch);
      }),
    );
  });

  it("credits a launch to the one cancel that ended it, when two cancels meet it", async () => {
    const gate = makeSessionLaunchGate();
    const counts = await Effect.runPromise(
      Effect.gen(function* () {
        const entered = yield* Deferred.make<true>();
        const launch = yield* Effect.forkChild(
          gate.run(
            "session_a",
            Deferred.succeed(entered, true).pipe(Effect.andThen(Effect.never)),
          ),
        );
        yield* Deferred.await(entered);
        const both = yield* Effect.all(
          [
            gate.cancel("session_a", Effect.succeed(true)),
            gate.cancel("session_a", Effect.succeed(true)),
          ],
          { concurrency: 2 },
        );
        yield* Fiber.join(launch);
        return both;
      }),
    );
    expect(counts.toSorted()).toEqual([0, 1]);
  });

  it("credits no launch that ended by itself while the cancel asked whether to end it", async () => {
    const gate = makeSessionLaunchGate();
    const count = await Effect.runPromise(
      Effect.gen(function* () {
        const entered = yield* Deferred.make<true>();
        const release = yield* Deferred.make<true>();
        const launch = yield* Effect.forkChild(
          gate.run(
            "session_a",
            Deferred.succeed(entered, true).pipe(
              Effect.andThen(Deferred.await(release)),
            ),
          ),
        );
        yield* Deferred.await(entered);
        const unwanted = Deferred.succeed(release, true).pipe(
          Effect.andThen(Fiber.join(launch)),
          Effect.as(true),
        );
        return yield* gate.cancel("session_a", unwanted);
      }),
    );
    expect(count).toBe(0);
  });
});
