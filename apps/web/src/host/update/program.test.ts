import { MaiaClientError } from "@maiaos/sdk";
import type {
  ShellUpdateApplied,
  ShellUpdateStatus,
  ShellUpdateWhen,
} from "@maiaos/sdk/shell";
import { Effect, Fiber, Ref, SubscriptionRef } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect, it } from "vitest";

import {
  makeShellUpdate,
  type ShellUpdate,
  type ShellUpdateCalls,
  UPDATE_CHECK,
} from "./program";

/** The shell's answer for a part it does not hold. */
const NOTHING = JSON.parse("null") as null;

const NOTHING_READY: ShellUpdateStatus = {
  bundleVersion: "0.1.0-canary.91",
  fallback: NOTHING,
  nativeUpdate: NOTHING,
  pendingBundle: NOTHING,
};

const readyStatus = (version: string): ShellUpdateStatus => ({
  ...NOTHING_READY,
  nativeUpdate: { ready: true, version },
});

type Answer<TValue> = MaiaClientError | TValue;

const answer = <TValue>(value: Answer<TValue>) =>
  value instanceof MaiaClientError ? Effect.fail(value) : Effect.succeed(value);

/** A shell and a Node whose answers the test sets, recording every busy report and apply. */
const fakes = Effect.gen(function* () {
  const status = yield* Ref.make<Answer<ShellUpdateStatus>>(NOTHING_READY);
  const applied = yield* Ref.make<Answer<ShellUpdateApplied>>("restarting");
  const idle = yield* Ref.make<Answer<boolean>>(true);
  const busyReports = yield* Ref.make<readonly boolean[]>([]);
  const applies = yield* Ref.make<readonly ShellUpdateWhen[]>([]);
  const sent = yield* Ref.make<readonly string[]>([]);
  const calls: ShellUpdateCalls = {
    apply: (when) =>
      Ref.update(applies, (before) => [...before, when]).pipe(
        Effect.andThen(
          Ref.update(sent, (before) => [...before, `apply ${when}`]),
        ),
        Effect.andThen(Ref.get(applied)),
        Effect.flatMap(answer),
      ),
    pageBusy: (busy) =>
      Ref.update(busyReports, (before) => [...before, busy]).pipe(
        Effect.andThen(
          Ref.update(sent, (before) => [...before, `busy ${busy}`]),
        ),
      ),
    status: Ref.get(status).pipe(Effect.flatMap(answer)),
  };
  const nodeIdle = Ref.get(idle).pipe(Effect.flatMap(answer));
  return { applied, applies, busyReports, calls, idle, nodeIdle, sent, status };
});

const settle = TestClock.withLive(Effect.sleep("10 millis"));

/** One more read of the program that follows. */
const nextRead = settle.pipe(
  Effect.andThen(TestClock.adjust(UPDATE_CHECK)),
  Effect.andThen(settle),
);

const cardOf = (update: ShellUpdate) => SubscriptionRef.get(update.state);

const run = <TValue, TError>(program: Effect.Effect<TValue, TError>) =>
  Effect.runPromise(program.pipe(Effect.provide(TestClock.layer())));

const refused = new MaiaClientError(
  "invalid_request",
  "The shell does not offer the update command.",
);

describe("the update card's program", () => {
  it("shows nothing until the shell holds a ready update, then offers it", async () => {
    const cards = await run(
      Effect.gen(function* () {
        const shell = yield* fakes;
        const update = yield* makeShellUpdate(shell.calls, shell.nodeIdle);
        const fiber = yield* Effect.forkChild(update.follow);
        yield* settle;
        const before = yield* cardOf(update);
        yield* Ref.set(shell.status, readyStatus("0.1.0-canary.92"));
        yield* nextRead;
        const after = yield* cardOf(update);
        yield* Fiber.interrupt(fiber);
        return [before, after];
      }),
    );
    expect(cards).toEqual([
      { kind: "none" },
      { busy: false, kind: "offer", version: "0.1.0-canary.92" },
    ]);
  });

  it("tells the shell each change of the Node's idle state, once", async () => {
    const reports = await run(
      Effect.gen(function* () {
        const shell = yield* fakes;
        yield* Ref.set(shell.status, readyStatus("2.0.0"));
        yield* Ref.set(shell.idle, false);
        const update = yield* makeShellUpdate(shell.calls, shell.nodeIdle);
        const fiber = yield* Effect.forkChild(update.follow);
        yield* settle;
        yield* nextRead;
        yield* Ref.set(shell.idle, true);
        yield* nextRead;
        yield* nextRead;
        yield* Fiber.interrupt(fiber);
        return yield* Ref.get(shell.busyReports);
      }),
    );
    expect(reports).toEqual([true, false]);
  });

  it("counts a Node that does not answer as busy and tells the shell", async () => {
    const [reports, card] = await run(
      Effect.gen(function* () {
        const shell = yield* fakes;
        yield* Ref.set(shell.status, readyStatus("2.0.0"));
        const update = yield* makeShellUpdate(shell.calls, shell.nodeIdle);
        const fiber = yield* Effect.forkChild(update.follow);
        yield* settle;
        yield* Ref.set(
          shell.idle,
          new MaiaClientError("transport_failure", "gone"),
        );
        yield* nextRead;
        const busyCard = yield* cardOf(update);
        yield* Fiber.interrupt(fiber);
        return [yield* Ref.get(shell.busyReports), busyCard] as const;
      }),
    );
    expect(reports).toEqual([false, true]);
    expect(card).toEqual({ busy: true, kind: "offer", version: "2.0.0" });
  });

  it("reads the Node again right before an apply, so a turn started since the last read is not cut", async () => {
    const sent = await run(
      Effect.gen(function* () {
        const shell = yield* fakes;
        yield* Ref.set(shell.status, readyStatus("2.0.0"));
        const update = yield* makeShellUpdate(shell.calls, shell.nodeIdle);
        const fiber = yield* Effect.forkChild(update.follow);
        yield* settle;
        yield* Ref.set(shell.idle, false);
        yield* Ref.set(shell.applied, "busy");
        yield* update.apply("now");
        yield* Fiber.interrupt(fiber);
        return yield* Ref.get(shell.sent);
      }),
    );
    expect(sent).toEqual(["busy false", "busy true", "apply now"]);
  });

  it("stops reading once the shell turns out to lack the update commands", async () => {
    const done = await run(
      Effect.gen(function* () {
        const shell = yield* fakes;
        yield* Ref.set(shell.status, refused);
        const update = yield* makeShellUpdate(shell.calls, shell.nodeIdle);
        const fiber = yield* Effect.forkChild(update.follow);
        yield* settle;
        return fiber.pollUnsafe() !== undefined;
      }),
    );
    expect(done).toBe(true);
  });

  it("Restart to update shows Updating… and stays there while the shell restarts", async () => {
    const [cards, applies] = await run(
      Effect.gen(function* () {
        const shell = yield* fakes;
        yield* Ref.set(shell.status, readyStatus("2.0.0"));
        const update = yield* makeShellUpdate(shell.calls, shell.nodeIdle);
        const fiber = yield* Effect.forkChild(update.follow);
        yield* settle;
        yield* update.apply("now");
        const applied = yield* cardOf(update);
        yield* nextRead;
        const afterRead = yield* cardOf(update);
        yield* Fiber.interrupt(fiber);
        return [[applied, afterRead], yield* Ref.get(shell.applies)] as const;
      }),
    );
    expect(cards).toEqual([
      { kind: "updating", version: "2.0.0" },
      { kind: "updating", version: "2.0.0" },
    ]);
    expect(applies).toEqual(["now"]);
  });

  it("Update when idle waits, and a shell that finds the page busy keeps the offer", async () => {
    const cards = await run(
      Effect.gen(function* () {
        const shell = yield* fakes;
        yield* Ref.set(shell.status, readyStatus("2.0.0"));
        yield* Ref.set(shell.idle, false);
        const update = yield* makeShellUpdate(shell.calls, shell.nodeIdle);
        const fiber = yield* Effect.forkChild(update.follow);
        yield* settle;
        yield* Ref.set(shell.applied, "busy");
        yield* update.apply("now");
        const refusedNow = yield* cardOf(update);
        yield* Ref.set(shell.applied, "waiting_for_idle");
        yield* update.apply("idle");
        const waiting = yield* cardOf(update);
        yield* nextRead;
        const afterRead = yield* cardOf(update);
        yield* Fiber.interrupt(fiber);
        return [refusedNow, waiting, afterRead];
      }),
    );
    expect(cards).toEqual([
      { busy: true, kind: "offer", version: "2.0.0" },
      { kind: "waiting", version: "2.0.0" },
      { kind: "waiting", version: "2.0.0" },
    ]);
  });

  it("a failed install says the app keeps its version; Later hides that version until a newer one is ready", async () => {
    const cards = await run(
      Effect.gen(function* () {
        const shell = yield* fakes;
        yield* Ref.set(shell.status, readyStatus("2.0.0"));
        yield* Ref.set(
          shell.applied,
          new MaiaClientError("transport_failure", "bad signature"),
        );
        const update = yield* makeShellUpdate(shell.calls, shell.nodeIdle);
        const fiber = yield* Effect.forkChild(update.follow);
        yield* settle;
        yield* update.apply("now");
        const failed = yield* cardOf(update);
        yield* update.later;
        yield* nextRead;
        const hidden = yield* cardOf(update);
        yield* Ref.set(shell.status, readyStatus("2.0.1"));
        yield* nextRead;
        const newer = yield* cardOf(update);
        yield* Fiber.interrupt(fiber);
        return [failed, hidden, newer];
      }),
    );
    expect(cards).toEqual([
      { kind: "failed", version: "2.0.0" },
      { kind: "none" },
      { busy: false, kind: "offer", version: "2.0.1" },
    ]);
  });
});
