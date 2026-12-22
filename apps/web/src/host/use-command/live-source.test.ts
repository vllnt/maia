import { MaiaClientError } from "@maiaos/sdk";
import { Effect, Fiber, Ref } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect, it } from "vitest";

import { type Fault, faultOf, followChanges } from "../../connection";
import { readsOf, stepOf } from "../resource";

import { countedOf, settingsOf } from "./live-source";

const RETRY = "1 second";

/** The Node's `saturated` refusal for a machine or an account with no room. */
const noRoom = (fields: object) =>
  new MaiaClientError("remote_error", "No room.", {
    remoteError: {
      code: "saturated",
      message: "Disk free 3% is below the 5% a new Session needs.",
      retryable: true,
      ...fields,
    },
  });

/** Moves the test clock on, with the fibers settled before and after. */
const pass = (duration: "1 second" | "10 seconds") =>
  TestClock.withLive(Effect.sleep("10 millis")).pipe(
    Effect.andThen(TestClock.adjust(duration)),
    Effect.andThen(TestClock.withLive(Effect.sleep("10 millis"))),
  );

/**
 * The count of reads a live source that always fails with `fault` sends in ten
 * seconds, paced as `followChanges` paces it with `RETRY` and no change.
 */
const readsIn10Seconds = (fault: Fault) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const reads = yield* Ref.make(0);
      const read = Effect.andThen(
        Ref.update(reads, (count) => count + 1),
        Effect.fail(fault),
      );
      const { retried, retry } = settingsOf({
        ...followChanges({}, RETRY),
        onDefect: "offline",
        read,
      });
      const fiber = yield* Effect.forkChild(
        readsOf(
          stepOf(
            read,
            () => {
              // The test counts the reads, not the held state.
            },
            retried === undefined ? {} : { retried },
          ),
          retry === undefined ? {} : { retry },
        ),
      );
      yield* pass("10 seconds");
      const count = yield* Ref.get(reads);
      yield* Fiber.interrupt(fiber);
      return count;
    }).pipe(Effect.provide(TestClock.layer())),
  );

describe("a live source that follows the Node's changes", () => {
  it.each([
    [
      "a machine with no room",
      faultOf(noRoom({ resource: "disk", saturation: "host" })),
    ],
    ["an account at its limit", faultOf(noRoom({ saturation: "account" }))],
    ["a role that may not read", "denied" as const],
    ["a read this Node lacks", "unavailable" as const],
  ])("reads once and stops asking for %s (D-398)", async (_, fault) => {
    expect(await readsIn10Seconds(fault)).toBe(1);
  });

  it.each(["busy", "offline"] as const)(
    "asks again every retry while the Node answers %s",
    async (fault) => {
      expect(await readsIn10Seconds(fault)).toBeGreaterThan(5);
    },
  );
});

describe("countedOf", () => {
  it("keeps an id while any surface shows it, and drops it when the last one stops", () => {
    const twice = countedOf(countedOf(new Map(), ["a"], 1), ["a", "b"], 1);
    expect([...twice]).toEqual([
      ["a", 2],
      ["b", 1],
    ]);
    expect([...countedOf(twice, ["a", "b"], -1)]).toEqual([["a", 1]]);
  });
});
