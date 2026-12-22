import { Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect, it } from "vitest";

import { sdkFailure } from "../../testing/command-fixtures.js";

import {
  beginCommand,
  type CommandCall,
  type CommandState,
  type Progress,
  runAttempt,
  settle,
} from "./command.js";

/** A run that records its calls and answers from `answers`, one per call. */
const recording = (answers: readonly (() => Promise<string>)[]) => {
  const calls: CommandCall[] = [];
  const run = (_input: string, call: CommandCall) => {
    calls.push(call);
    const answer = answers[calls.length - 1] ?? answers.at(-1);
    return answer === undefined
      ? Promise.reject(new Error("No answer."))
      : answer();
  };
  return { calls, run };
};

const done = (value: string) => () => Promise.resolve(value);
const refused = (code: string) => () => sdkFailure({ refusal: code });

const progressOf = async (
  run: ReturnType<typeof recording>["run"],
  attempt: { readonly commandId: string; readonly input: string },
) => {
  const seen: Progress<string, string>[] = [];
  await Effect.runPromise(
    runAttempt(run, attempt, (progress) => {
      seen.push(progress);
    }),
  );
  return seen;
};

const statesOf = (seen: readonly Progress<string, string>[]) =>
  seen.map(({ state }): CommandState<string> => state);

describe("a command's request", () => {
  it("sends the command's ID, a fresh message ID and a signal, and returns the answer", async () => {
    const { calls, run } = recording([done("receipt")]);
    const outcome = await Effect.runPromise(
      settle("command_one", (call) => run("input", call)),
    );
    expect(outcome).toEqual({ ok: true, value: "receipt" });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.commandId).toBe("command_one");
    expect(calls[0]?.options.messageId).toMatch(/^panel_[0-9a-f]{32}$/u);
    expect(calls[0]?.options.signal.aborted).toBe(false);
  });

  it("reports the failure in the screen's words and sends once", async () => {
    const { calls, run } = recording([refused("role_denied")]);
    const outcome = await Effect.runPromise(
      settle("command_one", (call) => run("input", call)),
    );
    expect(outcome).toEqual({ failure: { reason: "denied" }, ok: false });
    expect(calls).toHaveLength(1);
  });

  it("gives a command that the Node leaves unanswered 30 seconds, then calls it offline and aborts the request", async () => {
    const { calls, run } = recording([
      () => Promise.withResolvers<string>().promise,
    ]);
    const outcome = await Effect.runPromise(
      Effect.gen(function* () {
        const fiber = yield* Effect.forkChild(
          settle("command_one", (call) => run("input", call)),
        );
        yield* Effect.yieldNow;
        yield* TestClock.adjust("29 seconds");
        expect(fiber.pollUnsafe()).toBeUndefined();
        yield* TestClock.adjust("2 seconds");
        return yield* Fiber.join(fiber);
      }).pipe(Effect.provide(TestClock.layer())),
    );
    expect(outcome).toEqual({ failure: { reason: "offline" }, ok: false });
    expect(calls[0]?.options.signal.aborted).toBe(true);
  });
});

describe("a command's progress", () => {
  it("runs, then is done with the SDK's answer", async () => {
    const { run } = recording([done("receipt")]);
    const seen = await progressOf(run, {
      commandId: "command_one",
      input: "in",
    });
    expect(statesOf(seen)).toEqual([
      { status: "running" },
      { receipt: "receipt", status: "done" },
    ]);
    expect(seen.map(({ attempt }) => attempt?.commandId)).toEqual([
      "command_one",
      "command_one",
    ]);
  });

  it("fails with the reason and keeps the attempt a retry sends again", async () => {
    const { run } = recording([refused("storage_conflict")]);
    const attempt = { commandId: "command_one", input: "in" };
    const seen = await progressOf(run, attempt);
    expect(seen.at(-1)).toEqual({
      attempt,
      state: { reason: "conflict", status: "failed" },
    });
  });

  it("sends a retry under the same command ID and a new message ID, and never on its own", async () => {
    const { calls, run } = recording([
      () => sdkFailure({ silence: true }),
      done("receipt"),
    ]);
    const attempt = { commandId: "command_one", input: "in" };
    const first = await progressOf(run, attempt);
    expect(first.at(-1)?.state).toEqual({
      reason: "offline",
      status: "failed",
    });
    expect(calls).toHaveLength(1);
    const second = await progressOf(run, attempt);
    expect(second.at(-1)?.state).toEqual({
      receipt: "receipt",
      status: "done",
    });
    expect(calls.map(({ commandId }) => commandId)).toEqual([
      "command_one",
      "command_one",
    ]);
    expect(calls[0]?.options.messageId).not.toBe(calls[1]?.options.messageId);
  });

  it("begins each new command under its own command ID", async () => {
    const [first, second] = await Effect.runPromise(
      Effect.all([beginCommand("a"), beginCommand("a")]),
    );
    expect(first?.commandId).toMatch(/^command_[0-9a-f]{32}$/u);
    expect(second?.commandId).not.toBe(first?.commandId);
    expect(first?.input).toBe("a");
  });
});
