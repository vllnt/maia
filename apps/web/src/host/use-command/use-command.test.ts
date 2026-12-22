import { Effect, Layer } from "effect";
import { describe, expect, it } from "vitest";

import { Connection, makeConnection } from "../../connection";
import { fakePage } from "../../testing/fake-page";

import { type CommandState, makeCommandRunner } from "./use-command";

const page = Layer.succeed(
  Connection,
  makeConnection(fakePage(() => Response.json({}, { status: 500 })).platform),
);

/** A runner whose runs wait until the test settles them, in the order it picks. */
const held = () => {
  const states: CommandState<string>[] = [];
  const done: string[] = [];
  const forked: Effect.Effect<void, never, Connection>[] = [];
  const runner = makeCommandRunner<string>(
    {
      runFork: (program) => {
        forked.push(program);
      },
    },
    (state) => {
      states.push(state);
    },
  );
  const settle = (index: number) =>
    Effect.runPromise(Effect.provide(forked[index] ?? Effect.void, page));
  const onDone = (value: string) => {
    done.push(value);
  };
  return { done, onDone, runner, settle, states };
};

describe("a command's runs", () => {
  it("keep the last run's answer when an earlier one answers after it", async () => {
    const { done, onDone, runner, settle, states } = held();
    runner.run(Effect.succeed("older"), onDone);
    runner.run(Effect.succeed("newer"), onDone);
    await settle(1);
    await settle(0);
    expect(states.at(-1)).toStrictEqual({ status: "done", value: "newer" });
    expect(done).toStrictEqual(["newer"]);
  });

  it("drop the answer of a run in flight when the screen resets", async () => {
    const { done, onDone, runner, settle, states } = held();
    runner.run(Effect.succeed("late"), onDone);
    runner.reset();
    await settle(0);
    expect(states.at(-1)).toStrictEqual({ status: "idle" });
    expect(done).toStrictEqual([]);
  });

  it("drop the answer of a run in flight when the screen leaves, setting nothing", async () => {
    const { done, onDone, runner, settle, states } = held();
    runner.run(Effect.succeed("after leaving"), onDone);
    runner.leave();
    await settle(0);
    expect(states).toStrictEqual([{ status: "running" }]);
    expect(done).toStrictEqual([]);
  });

  it("show a refusal of the last run with the Node's words", async () => {
    const { runner, settle, states } = held();
    runner.run(Effect.fail({ detail: "quota", text: "No room." }));
    await settle(0);
    expect(states).toStrictEqual([
      { status: "running" },
      { detail: "quota", status: "failed", text: "No room." },
    ]);
  });
});
