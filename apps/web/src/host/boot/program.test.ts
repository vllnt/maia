import { MaiaClientError } from "@maiaos/sdk";
import type { ShellNodeLifecycle } from "@maiaos/sdk/shell";
import { type Duration, Effect, Fiber, Ref, SubscriptionRef } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect, it } from "vitest";

import { NO_CAPABILITIES } from "./capabilities";
import { PROFILE_PLACEHOLDER } from "./details";
import {
  BOOT_DEADLINE_MS,
  type BootLifecycle,
  makeBoot,
  READY_RECHECK,
  shellLifecycleOf,
} from "./program";
import { bootScreenOf } from "./screen";

const READY: ShellNodeLifecycle = {
  instanceId: "instance_one",
  owner: "external",
  pid: 42,
  profile: "work",
  state: "ready",
};

const MISSING: ShellNodeLifecycle = {
  reason: "node_not_running",
  state: "unavailable",
};

const STARTING: ShellNodeLifecycle = { profile: "work", state: "starting" };

const NOT_PAIRED: ShellNodeLifecycle = {
  reason: "not_paired",
  state: "unavailable",
};

const PAIR_INPUT = { code: "c".repeat(43), origin: "http://127.0.0.1:4448" };

/** A shell whose status reads answer `reads` in order (the last one repeats) and whose start answers `started`. */
const fakeShell = (
  reads: readonly (MaiaClientError | ShellNodeLifecycle)[],
  started: MaiaClientError | ShellNodeLifecycle = MISSING,
  {
    paired = Effect.void,
    unpaired = Effect.void,
  }: {
    readonly paired?: Effect.Effect<void, MaiaClientError>;
    readonly unpaired?: Effect.Effect<void, MaiaClientError>;
  } = {},
) =>
  Effect.gen(function* () {
    const read = yield* Ref.make(0);
    const starts = yield* Ref.make(0);
    const pairs = yield* Ref.make(0);
    const unpairs = yield* Ref.make(0);
    const answer = (value: MaiaClientError | ShellNodeLifecycle) =>
      value instanceof MaiaClientError
        ? Effect.fail(value)
        : Effect.succeed(value);
    const lifecycle: BootLifecycle = {
      pair: () =>
        Ref.update(pairs, (count) => count + 1).pipe(Effect.andThen(paired)),
      read: Ref.getAndUpdate(read, (count) => count + 1).pipe(
        Effect.flatMap((count) =>
          answer(reads[Math.min(count, reads.length - 1)] ?? MISSING),
        ),
      ),
      ready: Effect.void,
      start: Ref.update(starts, (count) => count + 1).pipe(
        Effect.andThen(answer(started)),
      ),
      unpair: Ref.update(unpairs, (count) => count + 1).pipe(
        Effect.andThen(unpaired),
      ),
    };
    return { lifecycle, pairs, starts, unpairs };
  });

const idle = TestClock.withLive(Effect.sleep("10 millis"));

const pass = (duration: Duration.Input) =>
  idle.pipe(Effect.andThen(TestClock.adjust(duration)), Effect.andThen(idle));

const run = <TValue, TError>(program: Effect.Effect<TValue, TError>) =>
  Effect.runPromise(program.pipe(Effect.provide(TestClock.layer())));

describe("the boot screen's program", () => {
  it("opens at once on a ready Node, asking for no start", async () => {
    const [state, starts] = await run(
      Effect.gen(function* () {
        const shell = yield* fakeShell([READY]);
        const boot = yield* makeBoot(shell.lifecycle);
        const fiber = yield* Effect.forkChild(boot.run);
        yield* idle;
        const now = yield* SubscriptionRef.get(boot.state);
        yield* Fiber.interrupt(fiber);
        return [now, yield* Ref.get(shell.starts)] as const;
      }),
    );
    expect(state).toEqual({ instanceId: "instance_one", step: "ready" });
    expect(starts).toBe(0);
  });

  it("asks for one start when no Node runs, then offers the way to start one", async () => {
    const [state, starts, profile] = await run(
      Effect.gen(function* () {
        const shell = yield* fakeShell([MISSING]);
        const boot = yield* makeBoot(shell.lifecycle);
        const fiber = yield* Effect.forkChild(boot.run);
        yield* idle;
        const now = yield* SubscriptionRef.get(boot.state);
        yield* Fiber.interrupt(fiber);
        return [
          now,
          yield* Ref.get(shell.starts),
          yield* boot.profile,
        ] as const;
      }),
    );
    expect(state).toEqual({ step: "missing" });
    expect(starts).toBe(1);
    expect(profile).toBeUndefined();
  });

  it("follows a starting Node every 250 ms until it is ready", async () => {
    const steps = await run(
      Effect.gen(function* () {
        const shell = yield* fakeShell([MISSING, STARTING, READY], STARTING);
        const boot = yield* makeBoot(shell.lifecycle);
        const fiber = yield* Effect.forkChild(boot.run);
        yield* idle;
        const first = yield* SubscriptionRef.get(boot.state);
        yield* pass("250 millis");
        const second = yield* SubscriptionRef.get(boot.state);
        yield* pass("250 millis");
        const third = yield* SubscriptionRef.get(boot.state);
        yield* Fiber.interrupt(fiber);
        return [first.step, second.step, third.step];
      }),
    );
    expect(steps).toEqual(["starting", "starting", "ready"]);
  });

  it("calls a Node that never gets ready unavailable at its deadline", async () => {
    const state = await run(
      Effect.gen(function* () {
        const shell = yield* fakeShell([STARTING], STARTING);
        const boot = yield* makeBoot(shell.lifecycle);
        const fiber = yield* Effect.forkChild(boot.run);
        yield* pass(BOOT_DEADLINE_MS);
        yield* pass("250 millis");
        const now = yield* SubscriptionRef.get(boot.state);
        yield* Fiber.interrupt(fiber);
        return now;
      }),
    );
    expect(state).toEqual({ reason: "readiness_timeout", step: "unavailable" });
  });

  it("names the shell's refusal as the reason", async () => {
    const state = await run(
      Effect.gen(function* () {
        const refused = new MaiaClientError("invalid_request", "denied");
        const shell = yield* fakeShell([refused], refused);
        const boot = yield* makeBoot(shell.lifecycle);
        const fiber = yield* Effect.forkChild(boot.run);
        yield* idle;
        const now = yield* SubscriptionRef.get(boot.state);
        yield* Fiber.interrupt(fiber);
        return now;
      }),
    );
    expect(state).toEqual({ reason: "invalid_request", step: "unavailable" });
  });

  it("opens without a Retry once the person starts the Node elsewhere, and shows the screen again when it goes", async () => {
    const steps = await run(
      Effect.gen(function* () {
        const shell = yield* fakeShell([MISSING, MISSING, READY, MISSING]);
        const boot = yield* makeBoot(shell.lifecycle);
        const fiber = yield* Effect.forkChild(boot.run);
        yield* idle;
        const first = yield* SubscriptionRef.get(boot.state);
        yield* pass(READY_RECHECK);
        yield* pass(READY_RECHECK);
        const second = yield* SubscriptionRef.get(boot.state);
        yield* pass(READY_RECHECK);
        const third = yield* SubscriptionRef.get(boot.state);
        yield* Fiber.interrupt(fiber);
        return [first.step, second.step, third.step];
      }),
    );
    expect(steps).toEqual(["missing", "ready", "missing"]);
  });

  it("starts again on Retry at most once per 5 s", async () => {
    const starts = await run(
      Effect.gen(function* () {
        const shell = yield* fakeShell([MISSING]);
        const boot = yield* makeBoot(shell.lifecycle);
        yield* boot.retry;
        yield* boot.retry;
        yield* pass("5 seconds");
        yield* boot.retry;
        return yield* Ref.get(shell.starts);
      }),
    );
    expect(starts).toBe(2);
  });
});

/** The boot screen's details, and the profile the boot keeps, after the shell answers `record` to every read and start. */
const bootAfter = (record: ShellNodeLifecycle) =>
  run(
    Effect.gen(function* () {
      const shell = yield* fakeShell([record], record);
      const boot = yield* makeBoot(shell.lifecycle);
      const fiber = yield* Effect.forkChild(boot.run);
      yield* idle;
      const state = yield* SubscriptionRef.get(boot.state);
      const profile = yield* boot.profile;
      yield* Fiber.interrupt(fiber);
      return {
        details: bootScreenOf(state, NO_CAPABILITIES, profile)?.details,
        profile,
      };
    }),
  );

describe("the profile in the boot details", () => {
  it("prints the profile an unavailable record names", async () => {
    const { details } = await bootAfter({ ...MISSING, profile: "work" });
    expect(details).toContain("maia-node --desktop --profile work");
    expect(details).toContain("Profile: work");
  });

  it("keeps the profile a failed record names, for the details a Try again shows", async () => {
    const { profile } = await bootAfter({
      profile: "work",
      reason: "spawn_failed",
      state: "failed",
    });
    expect(profile).toBe("work");
  });

  it("keeps the placeholder when the record names none", async () => {
    const { details } = await bootAfter(MISSING);
    expect(details).toContain(
      `maia-node --desktop --profile ${PROFILE_PLACEHOLDER}`,
    );
    expect(details).toContain("Profile: not named by the app");
  });
});

describe("pairing a shell that reaches its Node by pairing", () => {
  it("offers pairing while the shell holds no credential, and opens once a pairing took", async () => {
    const [before, after, pairs] = await run(
      Effect.gen(function* () {
        const shell = yield* fakeShell([NOT_PAIRED, READY], NOT_PAIRED);
        const boot = yield* makeBoot(shell.lifecycle);
        const fiber = yield* Effect.forkChild(boot.run);
        yield* idle;
        const first = yield* SubscriptionRef.get(boot.state);
        yield* boot.pair(PAIR_INPUT);
        const then = yield* SubscriptionRef.get(boot.state);
        yield* Fiber.interrupt(fiber);
        return [first, then, yield* Ref.get(shell.pairs)] as const;
      }),
    );
    expect(before).toEqual({ step: "pairing" });
    expect(after).toEqual({ instanceId: "instance_one", step: "ready" });
    expect(pairs).toBe(1);
  });

  it("shows why a pairing failed, and a recheck keeps the reason on the form", async () => {
    const [failed, rechecked] = await run(
      Effect.gen(function* () {
        const refused = new MaiaClientError(
          "invalid_request",
          "The pairing code expired.",
        );
        const shell = yield* fakeShell([NOT_PAIRED], NOT_PAIRED, {
          paired: Effect.fail(refused),
        });
        const boot = yield* makeBoot(shell.lifecycle);
        const fiber = yield* Effect.forkChild(boot.run);
        yield* idle;
        yield* boot.pair(PAIR_INPUT);
        const first = yield* SubscriptionRef.get(boot.state);
        yield* pass(READY_RECHECK);
        const later = yield* SubscriptionRef.get(boot.state);
        yield* Fiber.interrupt(fiber);
        return [first, later] as const;
      }),
    );
    expect(failed).toEqual({
      failure: "The pairing code expired.",
      step: "pairing",
    });
    expect(rechecked).toEqual(failed);
  });

  it("sends one pairing at a time: a second Pair while one runs does nothing", async () => {
    const pairs = await run(
      Effect.gen(function* () {
        const shell = yield* fakeShell([NOT_PAIRED], NOT_PAIRED, {
          paired: Effect.never,
        });
        const boot = yield* makeBoot(shell.lifecycle);
        const fiber = yield* Effect.forkChild(boot.run);
        yield* idle;
        const first = yield* Effect.forkChild(boot.pair(PAIR_INPUT));
        yield* idle;
        expect(yield* SubscriptionRef.get(boot.state)).toEqual({
          pending: true,
          step: "pairing",
        });
        yield* boot.pair(PAIR_INPUT);
        yield* Fiber.interrupt(first);
        yield* Fiber.interrupt(fiber);
        return yield* Ref.get(shell.pairs);
      }),
    );
    expect(pairs).toBe(1);
  });

  it("forgets the pairing on a sign-out and shows the pairing form at once, with no recheck", async () => {
    const [before, after, unpairs] = await run(
      Effect.gen(function* () {
        const shell = yield* fakeShell([READY, NOT_PAIRED]);
        const boot = yield* makeBoot(shell.lifecycle);
        const fiber = yield* Effect.forkChild(boot.run);
        yield* idle;
        const first = yield* SubscriptionRef.get(boot.state);
        yield* boot.forget;
        const then = yield* SubscriptionRef.get(boot.state);
        yield* Fiber.interrupt(fiber);
        return [first, then, yield* Ref.get(shell.unpairs)] as const;
      }),
    );
    expect(before).toEqual({ instanceId: "instance_one", step: "ready" });
    expect(after).toEqual({ step: "pairing" });
    expect(unpairs).toBe(1);
  });

  it("stays on the Node when the shell could not forget the pairing", async () => {
    const after = await run(
      Effect.gen(function* () {
        const shell = yield* fakeShell([READY], MISSING, {
          unpaired: Effect.fail(
            new MaiaClientError("outcome_unknown", "The shell did not answer."),
          ),
        });
        const boot = yield* makeBoot(shell.lifecycle);
        const fiber = yield* Effect.forkChild(boot.run);
        yield* idle;
        yield* boot.forget;
        const then = yield* SubscriptionRef.get(boot.state);
        yield* Fiber.interrupt(fiber);
        return then;
      }),
    );
    expect(after).toEqual({ instanceId: "instance_one", step: "ready" });
  });
});

describe("the SDK's lifecycle calls", () => {
  it("read a malformed answer as unavailable, never ready", async () => {
    const lifecycle = shellLifecycleOf(() =>
      Promise.resolve({ state: "ready" }),
    );
    await expect(Effect.runPromise(lifecycle.read)).resolves.toEqual({
      reason: "invalid_response",
      state: "unavailable",
    });
  });

  it("fail with the SDK's error when the shell refuses a call", async () => {
    const lifecycle = shellLifecycleOf(() => Promise.reject(new Error("no")));
    const error = await Effect.runPromise(Effect.flip(lifecycle.start));
    expect(error).toBeInstanceOf(MaiaClientError);
  });

  it("forget the pairing over shell_unpair", async () => {
    const calls: string[] = [];
    const lifecycle = shellLifecycleOf((command) => {
      calls.push(command);
      return Promise.resolve(JSON.parse("null"));
    });
    await Effect.runPromise(lifecycle.unpair);
    expect(calls).toEqual(["shell_unpair"]);
  });
});
