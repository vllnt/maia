import { Effect, Option } from "effect";
import { describe, expect, it } from "vitest";

import { answerOf, NOTHING, readWhen } from "./follow";

const run = <TValue>(program: Effect.Effect<TValue>) =>
  Effect.runPromise(program);

const refresh = () => {
  // A followed read's refresh: nothing to read again here.
};

describe("readWhen", () => {
  it("answers the program's value while wanted, and nothing without running it otherwise", async () => {
    let runs = 0;
    const program = Effect.sync(() => {
      runs += 1;
      return "snapshot";
    });
    expect(await run(readWhen(true, program))).toEqual(Option.some("snapshot"));
    expect(await run(readWhen(false, program))).toEqual(Option.none());
    expect(runs).toBe(1);
    expect(await run(NOTHING)).toEqual(Option.none());
  });
});

describe("answerOf", () => {
  it("gives a ready read's value, and nothing while it loads, failed or answered nothing", () => {
    expect(
      answerOf({
        refresh,
        state: { status: "ready", value: Option.some("thread") },
      }),
    ).toBe("thread");
    expect(
      answerOf<string>({
        refresh,
        state: { status: "ready", value: Option.none() },
      }),
    ).toBeUndefined();
    expect(
      answerOf<string>({ refresh, state: { status: "loading" } }),
    ).toBeUndefined();
    expect(
      answerOf<string>({
        refresh,
        state: { fault: "offline", status: "failed" },
      }),
    ).toBeUndefined();
  });
});
