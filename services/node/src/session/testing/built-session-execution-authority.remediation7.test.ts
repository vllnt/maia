import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import vm from "node:vm";

import { Cause, Effect, Exit, Fiber, Option } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect, it } from "vitest";

import { runSupervisedCli } from "./built-session-cli-supervisor.js";
import {
  BuiltSessionExecutionAuthority,
  type BuiltSessionInvocationRequest,
  type OfficialFakeControl,
  type OfficialFakeEventName,
  openBuiltSessionTestHarness,
} from "./built-session-execution-authority.js";
import type { BuiltSessionAuthorityFailure } from "./built-session-execution-failure.js";
import { decodeBoundaryHandle } from "./built-session-execution-handle.js";
import {
  decodeBoundedExit,
  decodeCensus,
  decodeInvocationRequest,
  decodeSupervisedCliRequest,
  isBrandSafeAbortSignal,
} from "./built-session-execution-input.js";
import { builtSessionExecutionLimits } from "./built-session-execution-policy.js";
import {
  decodeEmptyReceipt,
  decodePreparedReceipt,
  decodeRegistrationReceipt,
  decodeRootCreationReceipt,
  decodeSessionEmptyReceipt,
  decodeStartedReceipt,
  decodeTerminationReceipt,
} from "./built-session-execution-receipt.js";
import { freezeSnapshot } from "./built-session-execution-snapshot.js";

const failureReason = (
  exit: Exit.Exit<unknown, BuiltSessionAuthorityFailure>,
): string => {
  expect(Exit.isFailure(exit)).toBe(true);
  if (!Exit.isFailure(exit)) throw new Error("Expected failure.");
  return (
    Option.getOrUndefined(Cause.findErrorOption(exit.cause))?.reason ??
    "missing"
  );
};

const awaitCount = Effect.fn("BuiltSessionRemediation7.awaitCount")(function* (
  control: OfficialFakeControl,
  field: "eventWaiters" | "gateWaiters",
  expected: number,
) {
  const observed = yield* control.inspect().pipe(
    Effect.tap((snapshot) =>
      snapshot[field] === expected ? Effect.void : Effect.yieldNow,
    ),
    Effect.repeat({
      times: 9999,
      until: (snapshot) => snapshot[field] === expected,
    }),
  );
  if (observed[field] !== expected) {
    return yield* Effect.die(
      new Error(`${field} did not reach ${String(expected)}.`),
    );
  }
  return observed;
});

const eventNames: readonly OfficialFakeEventName[] = [
  "acquireEntered",
  "emptyEntered",
  "prepared",
  "prepareEntered",
  "semanticExitCompleted",
  "startDispatched",
  "startedAndWaitingForExit",
  "terminateEntered",
];

describe("built-session remediation-7 structural authority", () => {
  it("rejects every hostile session shape before allocating a session", async () => {
    let getterCount = 0;
    const accessor = Object.defineProperty({}, "rootPath", {
      enumerable: true,
      get: () => {
        getterCount += 1;
        return "/forged";
      },
    });
    const symbol = { rootPath: "/forged" } as Record<PropertyKey, unknown>;
    symbol[Symbol("forged")] = true;
    const cyclic: Record<string, unknown> = {};
    cyclic.rootPath = cyclic;
    const inherited = Object.create({ rootPath: "/forged" }) as object;
    const hostile = [
      accessor,
      { excess: true },
      symbol,
      cyclic,
      inherited,
      { rootPath: new Uint8Array([1]) },
      { rootPath: Number.NaN },
    ];
    const result = await Effect.runPromise(
      openBuiltSessionTestHarness({}).pipe(
        Effect.flatMap((harness) =>
          Effect.gen(function* () {
            const authority = yield* BuiltSessionExecutionAuthority;
            const rejected = yield* Effect.all(
              hostile.map((input) =>
                authority.createSession(input as never).pipe(Effect.exit),
              ),
              { concurrency: 1 },
            );
            const admitted = yield* Effect.all(
              Array.from(
                { length: builtSessionExecutionLimits.maxRetainedSessions },
                () => authority.createSession({}).pipe(Effect.exit),
              ),
              { concurrency: "unbounded" },
            );
            return { admitted, rejected };
          }).pipe(Effect.provide(harness.layer)),
        ),
      ),
    );
    expect(getterCount).toBe(0);
    expect(result.rejected.every(Exit.isFailure)).toBe(true);
    expect(result.admitted.every(Exit.isSuccess)).toBe(true);
  });

  it("rejects hostile authority records before root or provider work", async () => {
    const parent = await mkdtemp(join(tmpdir(), "maia-r7-"));
    let getterCount = 0;
    try {
      const result = await Effect.runPromise(
        openBuiltSessionTestHarness({}).pipe(
          Effect.flatMap((harness) =>
            Effect.gen(function* () {
              const authority = yield* BuiltSessionExecutionAuthority;
              const { sessionAuthorityId } = yield* authority.createSession({});
              const createRoot = yield* authority
                .createOwnedRoot(
                  Object.defineProperty(
                    {
                      createdAt: 1,
                      deadline: 2,
                      sessionAuthorityId,
                    },
                    "parentDirectory",
                    {
                      enumerable: true,
                      get: () => {
                        getterCount += 1;
                        return parent;
                      },
                    },
                  ) as never,
                )
                .pipe(Effect.exit);
              const prove = yield* authority
                .proveSessionEmpty(
                  Object.defineProperty(
                    {
                      cleanupReserveMilliseconds: 1,
                      maximumTotalMilliseconds: 2,
                    },
                    "sessionAuthorityId",
                    {
                      enumerable: true,
                      get: () => {
                        getterCount += 1;
                        return sessionAuthorityId;
                      },
                    },
                  ) as never,
                )
                .pipe(Effect.exit);
              const remove = yield* authority
                .removeOwnedRoot(
                  Object.defineProperty({}, "rootPath", {
                    enumerable: true,
                    get: () => {
                      getterCount += 1;
                      return parent;
                    },
                  }) as never,
                )
                .pipe(Effect.exit);
              const invocation = yield* authority
                .runInvocation(
                  Object.defineProperty({}, "program", {
                    enumerable: true,
                    get: () => {
                      getterCount += 1;
                      return "/forged";
                    },
                  }) as never,
                )
                .pipe(Effect.exit);
              return {
                createRoot,
                fake: yield* harness.control.inspect(),
                invocation,
                prove,
                remove,
              };
            }).pipe(Effect.provide(harness.layer)),
          ),
        ),
      );
      expect(getterCount).toBe(0);
      expect(failureReason(result.createRoot)).toBe("spawn");
      expect(failureReason(result.prove)).toBe("spawn");
      expect(failureReason(result.remove)).toBe("spawn");
      expect(failureReason(result.invocation)).toBe("spawn");
      expect(result.fake).toMatchObject({
        acquireCalls: 0,
        helpersCreated: 0,
        sessionEmptyProofCalls: 0,
        targetsCreated: 0,
      });
      expect(await readdir(parent)).toEqual([]);
    } finally {
      await rm(parent, { force: true, recursive: true });
    }
  });

  it("keeps getters outside every provider and handle decoder", async () => {
    let getterCount = 0;
    const accessor = Object.defineProperty({}, "attestation", {
      enumerable: true,
      get: () => {
        getterCount += 1;
        return "0".repeat(64);
      },
    });
    const decoders: readonly ((
      value: unknown,
    ) => Effect.Effect<unknown, unknown>)[] = [
      decodeBoundaryHandle,
      decodeBoundedExit,
      decodeCensus,
      decodePreparedReceipt,
      decodeRegistrationReceipt,
      decodeStartedReceipt,
      decodeTerminationReceipt,
      decodeEmptyReceipt,
      decodeSessionEmptyReceipt,
      decodeRootCreationReceipt,
    ];
    const exits = await Promise.all(
      decoders.map((decode) =>
        Effect.runPromise(decode(accessor).pipe(Effect.exit)),
      ),
    );
    expect(getterCount).toBe(0);
    expect(exits.every(Exit.isFailure)).toBe(true);
    const typedExit = await Effect.runPromise(
      decodeBoundedExit({
        code: 0,
        stderr: { bytes: new Uint8Array(), stored: 0 },
        stdout: { bytes: [], stored: 0 },
      }).pipe(Effect.exit),
    );
    expect(Exit.isFailure(typedExit)).toBe(true);
  });

  it("gates the closed public supervisor before reading accessors", async () => {
    let getterCount = 0;
    const exit = await Effect.runPromise(
      runSupervisedCli(
        Object.defineProperty({}, "deadlineMilliseconds", {
          enumerable: true,
          get: () => {
            getterCount += 1;
            return 10;
          },
        }) as never,
      ).pipe(Effect.exit),
    );
    expect(getterCount).toBe(0);
    expect(failureReason(exit)).toBe("spawn");
  });

  it("copies only bounded detached deeply frozen plain snapshots", () => {
    const source = { nested: [{ value: "safe" }] };
    const snapshot = freezeSnapshot(source);
    expect(snapshot).not.toBe(source);
    expect(Object.isFrozen(snapshot)).toBe(true);
    expect(Object.isFrozen(snapshot.nested)).toBe(true);
    expect(Object.isFrozen(snapshot.nested[0])).toBe(true);
    const sourceEntry = source.nested[0];
    const snapshotEntry = snapshot.nested[0];
    if (sourceEntry === undefined || snapshotEntry === undefined) {
      throw new Error("Expected detached snapshot entries.");
    }
    sourceEntry.value = "mutated";
    expect(snapshotEntry.value).toBe("safe");

    const sparse: unknown[] = [];
    sparse.length = 4_294_967_295;
    const cycle: Record<string, unknown> = {};
    cycle.self = cycle;
    const accessor = Object.defineProperty({}, "value", {
      enumerable: true,
      get: () => "forged",
    });
    class ArraySubclass<T> extends Array<T> {}
    expect(() => freezeSnapshot(sparse)).toThrow();
    expect(() => freezeSnapshot(cycle)).toThrow();
    expect(() => freezeSnapshot(accessor)).toThrow();
    expect(() => freezeSnapshot({ [Symbol("forged")]: true })).toThrow();
    expect(() => freezeSnapshot(new ArraySubclass(1))).toThrow();
    expect(() => freezeSnapshot(new Uint8Array([1]))).toThrow();
    expect(() =>
      freezeSnapshot(Array.from({ length: 65_537 }, () => 0)),
    ).toThrow();
    expect(() =>
      freezeSnapshot(
        Object.fromEntries(
          Array.from({ length: 1025 }, (_, index) => [String(index), index]),
        ),
      ),
    ).toThrow();
    expect(() => freezeSnapshot("x".repeat(256 * 1024 + 1))).toThrow();
    const deep = Array.from({ length: 17 }).reduce<unknown>(
      (nested) => ({ child: nested }),
      "leaf",
    );
    expect(() => freezeSnapshot(deep)).toThrow();
  });
});

describe("built-session remediation-7 waiter ownership", () => {
  it("caps aggregate event waiters at 32 and removes every exact identity", async () => {
    const result = await Effect.runPromise(
      openBuiltSessionTestHarness({}).pipe(
        Effect.flatMap((harness) =>
          Effect.gen(function* () {
            const fibers = yield* Effect.forEach(
              Array.from(
                { length: builtSessionExecutionLimits.maxEventWaiters },
                (_, index) => index,
              ),
              (index) =>
                Effect.gen(function* () {
                  const name =
                    eventNames[index % eventNames.length] ?? "prepared";
                  const fiber = yield* harness.control
                    .awaitEvent(name)
                    .pipe(Effect.forkChild);
                  yield* awaitCount(harness.control, "eventWaiters", index + 1);
                  return fiber;
                }),
              { concurrency: 1 },
            );
            const before = yield* harness.control.inspect();
            const overflow = yield* harness.control
              .awaitEvent("prepared")
              .pipe(Effect.exit);
            const after = yield* harness.control.inspect();
            yield* Fiber.interruptAll(fibers);
            yield* Fiber.awaitAll(fibers);
            const cleaned = yield* awaitCount(
              harness.control,
              "eventWaiters",
              0,
            );
            return { after, before, cleaned, overflow };
          }),
        ),
      ),
    );
    expect(Object.isFrozen(result.before)).toBe(true);
    expect(result.before.eventWaiters).toBe(32);
    expect(result.after.eventWaiters).toBe(32);
    expect(result.cleaned.eventWaiters).toBe(0);
    expect(failureReason(result.overflow)).toBe("deadline");
  });

  it("removes an event waiter on deterministic deadline", async () => {
    const result = await Effect.runPromise(
      openBuiltSessionTestHarness({})
        .pipe(
          Effect.flatMap((harness) =>
            Effect.gen(function* () {
              const fiber = yield* harness.control
                .awaitEvent("prepared")
                .pipe(Effect.forkChild);
              yield* awaitCount(harness.control, "eventWaiters", 1);
              yield* TestClock.adjust(
                builtSessionExecutionLimits.maxMaximumTotalMilliseconds,
              );
              const exit = yield* Fiber.await(fiber);
              const after = yield* awaitCount(
                harness.control,
                "eventWaiters",
                0,
              );
              return { after, exit };
            }),
          ),
        )
        .pipe(Effect.provide(TestClock.layer())),
    );
    expect(Exit.isFailure(result.exit)).toBe(true);
    expect(result.after.eventWaiters).toBe(0);
  });

  it("removes an event waiter when its owning scope shuts down", async () => {
    const result = await Effect.runPromise(
      openBuiltSessionTestHarness({}).pipe(
        Effect.flatMap((harness) =>
          Effect.gen(function* () {
            yield* Effect.scoped(
              Effect.gen(function* () {
                yield* harness.control
                  .awaitEvent("prepared")
                  .pipe(Effect.forkScoped);
                yield* awaitCount(harness.control, "eventWaiters", 1);
              }),
            );
            return yield* awaitCount(harness.control, "eventWaiters", 0);
          }),
        ),
      ),
    );
    expect(result.eventWaiters).toBe(0);
  });
});

const requestOf = (
  extra: Partial<BuiltSessionInvocationRequest> = {},
): BuiltSessionInvocationRequest => ({
  allowTestProvider: true,
  cleanupReserveMilliseconds: 20,
  cliArguments: ["--json"],
  environment: {},
  maximumTotalMilliseconds: 10_000,
  maxOutputBytes: 1024,
  ownerKind: "built-session-cli",
  program: "/fake/maia",
  ...extra,
});

const fillEventWaiters = Effect.fn("BuiltSessionRemediation7.fillEvents")(
  function* (control: OfficialFakeControl, count: number) {
    return yield* Effect.forEach(
      Array.from({ length: count }, (_, index) => index),
      (index) =>
        Effect.gen(function* () {
          const fiber = yield* control
            .awaitEvent("prepared")
            .pipe(Effect.forkChild);
          yield* awaitCount(control, "eventWaiters", index + 1);
          return fiber;
        }),
      { concurrency: 1 },
    );
  },
);

const fillGateWaiters = Effect.fn("BuiltSessionRemediation7.fillGates")(
  function* (input: {
    readonly authority: BuiltSessionExecutionAuthority["Service"];
    readonly control: OfficialFakeControl;
    readonly count: number;
    readonly sessionAuthorityId: string;
  }) {
    const { authority, control, count, sessionAuthorityId } = input;
    const request = requestOf({ sessionAuthorityId });
    return yield* Effect.forEach(
      Array.from({ length: count }, (_, index) => index),
      (index) =>
        Effect.gen(function* () {
          const entered = yield* control
            .awaitEvent("acquireEntered")
            .pipe(Effect.forkChild);
          const invocation = yield* authority
            .runInvocation(request)
            .pipe(Effect.forkChild);
          yield* Fiber.join(entered);
          yield* awaitCount(control, "gateWaiters", index + 1);
          return invocation;
        }),
      { concurrency: 1 },
    );
  },
);

describe("built-session remediation-7 aggregate waiter cap", () => {
  it("rejects the 33rd waiter when 32 events already retain capacity", async () => {
    const result = await Effect.runPromise(
      openBuiltSessionTestHarness({ heldGates: ["open"] }).pipe(
        Effect.flatMap((harness) =>
          Effect.gen(function* () {
            const authority = yield* BuiltSessionExecutionAuthority;
            const { sessionAuthorityId } = yield* authority.createSession({});
            const fibers = yield* fillEventWaiters(harness.control, 32);
            const overflow = yield* authority
              .runInvocation(requestOf({ sessionAuthorityId }))
              .pipe(Effect.exit);
            const atCapacity = yield* harness.control.inspect();
            yield* Fiber.interruptAll(fibers);
            yield* Fiber.awaitAll(fibers);
            const cleaned = yield* awaitCount(
              harness.control,
              "eventWaiters",
              0,
            );
            return { atCapacity, cleaned, overflow };
          }).pipe(Effect.provide(harness.layer)),
        ),
      ),
    );
    expect(failureReason(result.overflow)).toBe("cleanup_unknown");
    expect(result.atCapacity.eventWaiters).toBe(32);
    expect(result.atCapacity.gateWaiters).toBe(0);
    expect(result.cleaned.eventWaiters).toBe(0);
    expect(result.cleaned.gateWaiters).toBe(0);
  });

  it("rejects the 33rd waiter when 32 gates already retain capacity", async () => {
    const result = await Effect.runPromise(
      openBuiltSessionTestHarness({ heldGates: ["open"] }).pipe(
        Effect.flatMap((harness) =>
          Effect.gen(function* () {
            const authority = yield* BuiltSessionExecutionAuthority;
            const { sessionAuthorityId } = yield* authority.createSession({});
            const fibers = yield* fillGateWaiters({
              authority,
              control: harness.control,
              count: 32,
              sessionAuthorityId,
            });
            const overflow = yield* harness.control
              .awaitEvent("prepared")
              .pipe(Effect.exit);
            const atCapacity = yield* harness.control.inspect();
            yield* Fiber.interruptAll(fibers);
            yield* Fiber.awaitAll(fibers);
            const cleaned = yield* awaitCount(
              harness.control,
              "gateWaiters",
              0,
            );
            return { atCapacity, cleaned, overflow };
          }).pipe(Effect.provide(harness.layer)),
        ),
      ),
    );
    expect(failureReason(result.overflow)).toBe("deadline");
    expect(result.atCapacity.eventWaiters).toBe(0);
    expect(result.atCapacity.gateWaiters).toBe(32);
    expect(result.cleaned.eventWaiters).toBe(0);
    expect(result.cleaned.gateWaiters).toBe(0);
  });

  it("rejects the 33rd waiter across a mixed 16+16 aggregate", async () => {
    const result = await Effect.runPromise(
      openBuiltSessionTestHarness({ heldGates: ["open"] }).pipe(
        Effect.flatMap((harness) =>
          Effect.gen(function* () {
            const authority = yield* BuiltSessionExecutionAuthority;
            const { sessionAuthorityId } = yield* authority.createSession({});
            const events = yield* fillEventWaiters(harness.control, 16);
            const gates = yield* fillGateWaiters({
              authority,
              control: harness.control,
              count: 16,
              sessionAuthorityId,
            });
            const overflow = yield* harness.control
              .awaitEvent("startedAndWaitingForExit")
              .pipe(Effect.exit);
            const atCapacity = yield* harness.control.inspect();
            yield* Fiber.interruptAll([...events, ...gates]);
            yield* Fiber.awaitAll([...events, ...gates]);
            const cleaned = yield* awaitCount(
              harness.control,
              "eventWaiters",
              0,
            );
            return { atCapacity, cleaned, overflow };
          }).pipe(Effect.provide(harness.layer)),
        ),
      ),
    );
    expect(failureReason(result.overflow)).toBe("deadline");
    expect(result.atCapacity.eventWaiters).toBe(16);
    expect(result.atCapacity.gateWaiters).toBe(16);
    expect(result.cleaned.eventWaiters).toBe(0);
    expect(result.cleaned.gateWaiters).toBe(0);
  });

  it("returns mixed waiters to zero after interruption, deadline, and scope", async () => {
    const result = await Effect.runPromise(
      openBuiltSessionTestHarness({ heldGates: ["open"] })
        .pipe(
          Effect.flatMap((harness) =>
            Effect.gen(function* () {
              const authority = yield* BuiltSessionExecutionAuthority;
              const { sessionAuthorityId } = yield* authority.createSession({});
              const interruptedEvents = yield* fillEventWaiters(
                harness.control,
                4,
              );
              const interruptedGates = yield* fillGateWaiters({
                authority,
                control: harness.control,
                count: 4,
                sessionAuthorityId,
              });
              yield* Fiber.interruptAll([
                ...interruptedEvents,
                ...interruptedGates,
              ]);
              yield* Fiber.awaitAll([
                ...interruptedEvents,
                ...interruptedGates,
              ]);
              const afterInterrupt = yield* awaitCount(
                harness.control,
                "eventWaiters",
                0,
              );
              const deadlineFiber = yield* harness.control
                .awaitEvent("prepared")
                .pipe(Effect.forkChild);
              yield* awaitCount(harness.control, "eventWaiters", 1);
              yield* TestClock.adjust(
                builtSessionExecutionLimits.maxMaximumTotalMilliseconds,
              );
              const deadlineExit = yield* Fiber.await(deadlineFiber);
              const afterDeadline = yield* awaitCount(
                harness.control,
                "eventWaiters",
                0,
              );
              yield* Effect.scoped(
                Effect.gen(function* () {
                  yield* harness.control
                    .awaitEvent("prepared")
                    .pipe(Effect.forkScoped);
                  yield* awaitCount(harness.control, "eventWaiters", 1);
                }),
              );
              const afterScope = yield* awaitCount(
                harness.control,
                "eventWaiters",
                0,
              );
              return {
                afterDeadline,
                afterInterrupt,
                afterScope,
                deadlineExit,
              };
            }).pipe(Effect.provide(harness.layer)),
          ),
        )
        .pipe(Effect.provide(TestClock.layer())),
    );
    expect(result.afterInterrupt.eventWaiters).toBe(0);
    expect(result.afterInterrupt.gateWaiters).toBe(0);
    expect(Exit.isFailure(result.deadlineExit)).toBe(true);
    expect(result.afterDeadline.eventWaiters).toBe(0);
    expect(result.afterDeadline.gateWaiters).toBe(0);
    expect(result.afterScope.eventWaiters).toBe(0);
    expect(result.afterScope.gateWaiters).toBe(0);
  });
});

describe("built-session remediation-7 AbortSignal brand safety", () => {
  const invocationBase = {
    allowTestProvider: true,
    cleanupReserveMilliseconds: 20,
    cliArguments: ["--json"],
    environment: {},
    maximumTotalMilliseconds: 80,
    maxOutputBytes: 1024,
    ownerKind: "built-session-cli" as const,
    program: "/fake/maia",
  };

  it("rejects prototype-forged AbortSignal before Schema and allocation", async () => {
    let getterCount = 0;
    const forged = Object.create(AbortSignal.prototype) as AbortSignal;
    Object.defineProperty(forged, "aborted", {
      configurable: true,
      enumerable: true,
      get: () => {
        getterCount += 1;
        return false;
      },
    });
    const protoOnly = Object.create(AbortSignal.prototype) as AbortSignal;
    expect(isBrandSafeAbortSignal(forged)).toBe(false);
    expect(isBrandSafeAbortSignal(protoOnly)).toBe(false);
    expect(protoOnly instanceof AbortSignal).toBe(true);
    const decoded = await Effect.runPromise(
      decodeInvocationRequest({
        ...invocationBase,
        abortSignal: protoOnly,
      }).pipe(Effect.exit),
    );
    expect(Exit.isFailure(decoded)).toBe(true);
    const result = await Effect.runPromise(
      openBuiltSessionTestHarness({}).pipe(
        Effect.flatMap((harness) =>
          Effect.gen(function* () {
            const authority = yield* BuiltSessionExecutionAuthority;
            const { sessionAuthorityId } = yield* authority.createSession({});
            const exit = yield* authority
              .runInvocation({
                ...invocationBase,
                abortSignal: forged,
                sessionAuthorityId,
              })
              .pipe(Effect.exit);
            const ids =
              yield* authority.inspectSessionInvocations(sessionAuthorityId);
            const fake = yield* harness.control.inspect();
            return { exit, fake, ids };
          }).pipe(Effect.provide(harness.layer)),
        ),
      ),
    );
    expect(getterCount).toBe(0);
    expect(failureReason(result.exit)).toBe("spawn");
    expect(result.ids).toEqual([]);
    expect(result.fake.helpersCreated).toBe(0);
    expect(result.fake.targetsCreated).toBe(0);
    expect(result.fake.acquireCalls).toBe(0);
  });

  it("rejects a cross-realm AbortSignal brand mismatch", async () => {
    const realm = vm.createContext();
    const foreign = vm.runInContext(
      "({ aborted: false })",
      realm,
    ) as AbortSignal;
    const foreignForged = vm.runInContext(
      "Object.create(proto)",
      vm.createContext({ proto: AbortSignal.prototype }),
    ) as AbortSignal;
    expect(foreign instanceof AbortSignal).toBe(false);
    expect(isBrandSafeAbortSignal(foreign)).toBe(false);
    expect(foreignForged instanceof AbortSignal).toBe(true);
    expect(isBrandSafeAbortSignal(foreignForged)).toBe(false);
    const decoded = await Effect.runPromise(
      decodeInvocationRequest({
        ...invocationBase,
        abortSignal: foreign,
      }).pipe(Effect.exit),
    );
    const supervised = await Effect.runPromise(
      decodeSupervisedCliRequest({
        abortSignal: foreign,
        cliArguments: ["--json"],
        deadlineMilliseconds: 80,
        environment: {},
        forceKillAfterMilliseconds: 20,
        maxOutputBytes: 1024,
        postKillWaitMilliseconds: 20,
        program: "/fake/maia",
        streamSettleMilliseconds: 20,
      }).pipe(Effect.exit),
    );
    expect(Exit.isFailure(decoded)).toBe(true);
    expect(Exit.isFailure(supervised)).toBe(true);
  });

  it("keeps a genuine local AbortSignal cancellable and scoped", async () => {
    expect(isBrandSafeAbortSignal(new AbortController().signal)).toBe(true);
    const result = await Effect.runPromise(
      openBuiltSessionTestHarness({ heldGates: ["exit"] }).pipe(
        Effect.flatMap((harness) =>
          Effect.gen(function* () {
            const authority = yield* BuiltSessionExecutionAuthority;
            const { sessionAuthorityId } = yield* authority.createSession({});
            const abort = new AbortController();
            const fiber = yield* authority
              .runInvocation({
                ...invocationBase,
                abortSignal: abort.signal,
                sessionAuthorityId,
              })
              .pipe(Effect.forkChild);
            yield* harness.control.awaitEvent("startedAndWaitingForExit");
            abort.abort();
            const exit = yield* Fiber.await(fiber);
            const ids =
              yield* authority.inspectSessionInvocations(sessionAuthorityId);
            return { exit, ids };
          }).pipe(Effect.provide(harness.layer)),
        ),
      ),
    );
    expect(failureReason(result.exit)).toBe("cleanup_unknown");
    expect(result.ids).toHaveLength(1);
  });
});
