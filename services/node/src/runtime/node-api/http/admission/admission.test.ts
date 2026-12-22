import { Effect, Semaphore } from "effect";
import { describe, expect, it } from "vitest";

import { takePendingPermit, withStreamAdmission } from "./admission.js";

const available = (permits: Semaphore.Semaphore) =>
  permits
    .withPermitsIfAvailable(1)(Effect.void)
    .pipe(Effect.map((taken) => taken._tag === "Some"));

describe("pending-handshake permits", () => {
  it("gives a permit back once, early or at the scope's end, and refuses when none is free", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const permits = yield* Semaphore.make(1);
        yield* Effect.scoped(
          Effect.gen(function* () {
            const first = yield* takePendingPermit(permits);
            expect(first.held).toBe(true);
            expect((yield* takePendingPermit(permits)).held).toBe(false);
            yield* first.release;
            yield* first.release;
            expect(yield* available(permits)).toBe(true);
          }),
        );
        expect(yield* permits.takeIfAvailable(2)).toBe(false);
        yield* Effect.scoped(
          Effect.flatMap(takePendingPermit(permits), (permit) =>
            Effect.sync(() => {
              expect(permit.held).toBe(true);
            }),
          ),
        );
        expect(yield* available(permits)).toBe(true);
      }),
    ));
});

describe("established-stream permits", () => {
  it("names the first full slot in order and runs the stream when all are free", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const slots = {
          connections: yield* Semaphore.make(1),
          nonControl: yield* Semaphore.make(1),
          observations: yield* Semaphore.make(0),
        };
        const refusal = (reason: string) => Effect.succeed(reason);
        expect(
          yield* withStreamAdmission(slots, Effect.succeed("ran"), refusal),
        ).toBe("The Node API observation limit was reached.");
        yield* slots.observations.release(1);
        expect(
          yield* withStreamAdmission(slots, Effect.succeed("ran"), refusal),
        ).toBe("ran");
      }),
    ));
});
