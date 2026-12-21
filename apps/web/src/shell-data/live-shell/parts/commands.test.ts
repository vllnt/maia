import { Deferred, Effect, Layer, ManagedRuntime } from "effect";
import { describe, expect, it } from "vitest";

import { Connection, makeConnection } from "../../../connection";
import { fakePage, refused } from "../../../testing/fake-page";

import { forkIn, startedOf } from "./commands";

const runtimeOf = () =>
  ManagedRuntime.make(
    Layer.succeed(Connection, makeConnection(fakePage(refused).platform)),
  );

describe("forkIn", () => {
  it("tells each program's answer to its caller, one fiber each", async () => {
    const fork = forkIn(runtimeOf());
    const told = await Effect.runPromise(
      Effect.gen(function* () {
        const first = yield* Deferred.make<string>();
        const second = yield* Deferred.make<string>();
        fork(Effect.succeed("one"), (value) => {
          Deferred.doneUnsafe(first, Effect.succeed(value));
        });
        fork(Effect.succeed("two"), (value) => {
          Deferred.doneUnsafe(second, Effect.succeed(value));
        });
        return [yield* Deferred.await(first), yield* Deferred.await(second)];
      }),
    );
    expect(told).toEqual(["one", "two"]);
  });

  it("interrupts the program at its stop, so it tells nothing", async () => {
    const fork = forkIn(runtimeOf());
    const told: string[] = [];
    const interrupted = await Effect.runPromise(
      Effect.gen(function* () {
        const stopped = yield* Deferred.make<boolean>();
        const stop = fork(
          Effect.onInterrupt(Effect.as(Effect.never, "late"), () =>
            Deferred.succeed(stopped, true),
          ),
          (value) => {
            told.push(value);
          },
        );
        stop();
        return yield* Deferred.await(stopped);
      }),
    );
    expect(interrupted).toBe(true);
    expect(told).toEqual([]);
  });
});

describe("startedOf", () => {
  it("keeps the last background start, forgets it on clear, and keeps the next one", () => {
    const kept: unknown[] = [];
    const setValue = (next: unknown) => {
      kept.push(next);
    };
    const value = {
      route: { kind: "workspace", workspaceId: "w" },
      title: "t",
    } as const;
    const started = startedOf(value, setValue);
    expect(started.value).toBe(value);
    started.clear();
    started.set(value);
    expect(kept).toEqual([undefined, value]);
    expect(startedOf(undefined, setValue)).not.toHaveProperty("value");
  });
});
