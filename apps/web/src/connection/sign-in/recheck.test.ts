import { createLocalNodeClient, type MaiaTransport } from "@maiaos/sdk";
import { Duration, Effect, Fiber } from "effect";
import { describe, expect, it } from "vitest";

import {
  type Check,
  checkSession,
  recheckSession,
  REFUSALS_TO_SIGN_OUT,
} from "./recheck";

/** A check that finds each answer of `found` in turn, then the last one again. */
const checksOf = (found: readonly Check[]) => {
  let count = 0;
  const check = Effect.sync((): Check => {
    const next = found[Math.min(count, found.length - 1)] ?? "answered";
    count += 1;
    return next;
  });
  return { check, count: () => count };
};

const recheck = (check: Effect.Effect<Check>) =>
  Effect.runPromise(recheckSession(check, undefined, "1 millis"));

describe("a check of the session after a 401", () => {
  it("ends the session only once the Node refuses it again and again", async () => {
    const checks = checksOf(["refused"]);
    expect(await recheck(checks.check)).toBe("ended");
    expect(checks.count()).toBe(REFUSALS_TO_SIGN_OUT);
  });

  it("keeps the session when the Node answers again, as after a restart", async () => {
    const checks = checksOf(["refused", "refused", "answered"]);
    expect(await recheck(checks.check)).toBe("holds");
    expect(checks.count()).toBe(3);
  });

  it("keeps the session while the Node does not answer at all", async () => {
    expect(await recheck(checksOf(["unreachable"]).check)).toBe("holds");
  });

  it("tells each wait with its attempt, doubling from the first wait", async () => {
    const waits: string[] = [];
    const found = await Effect.runPromise(
      recheckSession(
        checksOf(["refused"]).check,
        (attempt, wait) =>
          Effect.sync(() => {
            waits.push(`${String(attempt)}:${String(Duration.toMillis(wait))}`);
          }),
        "2 seconds",
      ),
    );
    expect(found).toBe("ended");
    expect(waits).toEqual(["1:2000", "2:4000", "3:8000"]);
  });

  it("counts refusals across a Node that did not answer between them", async () => {
    const checks = checksOf([
      "refused",
      "unreachable",
      "refused",
      "refused",
      "refused",
    ]);
    expect(await recheck(checks.check)).toBe("ended");
  });
});

describe("one check of the session", () => {
  it("aborts its status request when the check is interrupted", async () => {
    const signals: (AbortSignal | undefined)[] = [];
    const silent: MaiaTransport = {
      request: (_envelope, options) => {
        signals.push(options?.signal);
        return Effect.runPromise(Effect.never);
      },
    };
    await Effect.runPromise(
      Effect.gen(function* () {
        const fiber = yield* Effect.forkChild(
          checkSession(createLocalNodeClient(silent)),
        );
        yield* Effect.andThen(
          Effect.yieldNow,
          Effect.sync(() => signals.length),
        ).pipe(Effect.repeat({ times: 1000, until: (sent) => sent > 0 }));
        yield* Fiber.interrupt(fiber);
      }),
    );
    expect(signals.map((signal) => signal?.aborted)).toEqual([true]);
  });
});
