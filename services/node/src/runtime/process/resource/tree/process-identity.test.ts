import { mkdtemp, open, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { it as effectIt } from "@effect/vitest";
import { Effect, Fiber, Logger, Metric, Semaphore } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect, it, vi } from "vitest";

import { processResourcePolicy } from "../contract/index.js";

import {
  captureLaunchLeaderIdentity,
  readLinuxProcessIdentity,
  readLinuxProcessIdentityWithOpen,
} from "./process-identity.js";
import { recordSamplerHandleCloseFailure } from "./telemetry.js";

type ProcfsFileHandle = Awaited<ReturnType<typeof open>>;

const linuxStat = (
  processId: number,
  processGroupId: number,
  startTimeTicks: bigint,
): string => {
  const fields = [
    "S",
    "1",
    String(processGroupId),
    String(processGroupId),
    "0",
    "-1",
    ...Array.from({ length: 9 }, () => "0"),
    "20",
    "0",
    "1",
    "0",
    String(startTimeTicks),
    "0",
    "0",
  ];
  return `${String(processId)} (command with ) delimiter) ${fields.join(" ")}`;
};

const withDeadline = async <TValue>(
  promise: Promise<TValue>,
): Promise<TValue> => {
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new Error("interruption did not return promptly"));
    }, 1000);
  });
  try {
    return await Promise.race([promise, deadline]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
};

const makeBarrier = (): {
  readonly promise: Promise<void>;
  readonly release: () => void;
} => {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
};

const requiredAt = <TValue>(
  values: readonly TValue[],
  index: number,
): TValue => {
  const value = values[index];
  if (value === undefined)
    throw new Error(`missing test value at ${String(index)}`);
  return value;
};

const revoked = <TTarget extends object>(target: TTarget): TTarget => {
  const revocable = Proxy.revocable(target, {});
  revocable.revoke();
  return revocable.proxy;
};

const failureOf = async (
  openFile: (path: string) => Promise<ProcfsFileHandle>,
) =>
  Effect.runPromise(
    Effect.result(
      readLinuxProcessIdentityWithOpen(process.pid, openFile, {
        openAdmission: Semaphore.makeUnsafe(1),
      }),
    ),
  );

describe("process launch identity", () => {
  it("retains all eight production permits through late close and admits the ninth waiter only after settlement", async () => {
    expect(processResourcePolicy.maximumConcurrentProcfsIdentityOpens).toBe(8);
    const firstEightOpenStarted = makeBarrier();
    const ninthOpenStarted = makeBarrier();
    const fullPermitDrainObserved = makeBarrier();
    const closeStarted = Array.from({ length: 8 }, makeBarrier);
    const closeAllowed = Array.from({ length: 8 }, makeBarrier);
    const pendingOpenResolvers: ((handle: ProcfsFileHandle) => void)[] = [];
    const pendingOpens = Array.from(
      { length: 8 },
      () =>
        new Promise<ProcfsFileHandle>((resolve) => {
          pendingOpenResolvers.push(resolve);
        }),
    );
    const closes = closeStarted.map(({ release }, index) =>
      vi.fn(async () => {
        release();
        await requiredAt(closeAllowed, index).promise;
      }),
    );
    const reads = Array.from({ length: 8 }, () =>
      vi.fn(() =>
        Promise.reject(new Error("a cancelled acquisition must never read")),
      ),
    );
    const handles = closes.map(
      (close, index) =>
        ({ close, read: reads[index] }) as unknown as ProcfsFileHandle,
    );
    const drainRejectors: ((reason: Error) => void)[] = [];
    const caretakers: Fiber.Fiber<void>[] = [];
    const observeCaretaker = (caretaker: Fiber.Fiber<void>): void => {
      caretakers.push(caretaker);
    };
    const openFile = vi.fn(() => {
      const index = openFile.mock.calls.length - 1;
      if (index < 8) {
        if (index === 7) firstEightOpenStarted.release();
        return requiredAt(pendingOpens, index);
      }
      ninthOpenStarted.release();
      return Promise.reject(
        Object.assign(new Error("the process exited"), { code: "ESRCH" }),
      );
    });
    const sourceFibers = Array.from({ length: 9 }, () =>
      Effect.runFork(
        Effect.result(
          readLinuxProcessIdentityWithOpen(process.pid, openFile, {
            observeCaretaker,
          }),
        ),
      ),
    );
    let drainFibers = sourceFibers.slice(0, 0);

    try {
      await withDeadline(firstEightOpenStarted.promise);
      expect(openFile).toHaveBeenCalledTimes(8);
      expect(caretakers).toHaveLength(8);

      await Promise.all(
        sourceFibers
          .slice(0, 8)
          .map((fiber) =>
            withDeadline(Effect.runPromise(Fiber.interrupt(fiber))),
          ),
      );
      pendingOpenResolvers.forEach((resolve, index) => {
        resolve(requiredAt(handles, index));
      });
      await withDeadline(
        Promise.all(closeStarted.map(({ promise }) => promise)),
      );
      expect(openFile).toHaveBeenCalledTimes(8);
      reads.forEach((read) => {
        expect(read).not.toHaveBeenCalled();
      });
      closes.forEach((close) => {
        expect(close).toHaveBeenCalledTimes(1);
      });

      requiredAt(closeAllowed, 0).release();
      await withDeadline(ninthOpenStarted.promise);
      const ninth = await withDeadline(
        Effect.runPromise(Fiber.join(requiredAt(sourceFibers, 8))),
      );
      expect(ninth).toMatchObject({
        _tag: "Failure",
        failure: "process_churn",
      });
      expect(openFile).toHaveBeenCalledTimes(9);

      closeAllowed.slice(1).forEach(({ release }) => {
        release();
      });
      await withDeadline(
        Effect.runPromise(
          Effect.forEach(caretakers, Fiber.join, { discard: true }),
        ),
      );
      expect(caretakers).toHaveLength(9);

      const drainOpen = vi.fn(
        () =>
          new Promise<ProcfsFileHandle>((_resolve, reject) => {
            drainRejectors.push(reject);
            if (drainOpen.mock.calls.length === 8) {
              fullPermitDrainObserved.release();
            }
          }),
      );
      drainFibers = Array.from({ length: 8 }, () =>
        Effect.runFork(
          Effect.result(
            readLinuxProcessIdentityWithOpen(process.pid, drainOpen, {
              observeCaretaker,
            }),
          ),
        ),
      );
      await withDeadline(fullPermitDrainObserved.promise);
      drainRejectors.forEach((reject) => {
        reject(
          Object.assign(new Error("the process exited"), { code: "ESRCH" }),
        );
      });
      await Promise.all(
        drainFibers.map((fiber) =>
          withDeadline(Effect.runPromise(Fiber.join(fiber))),
        ),
      );
      await withDeadline(
        Effect.runPromise(
          Effect.forEach(caretakers.slice(9), Fiber.join, { discard: true }),
        ),
      );
      expect(drainOpen).toHaveBeenCalledTimes(8);
      expect(caretakers).toHaveLength(17);
    } finally {
      pendingOpenResolvers.forEach((resolve, index) => {
        resolve(requiredAt(handles, index));
      });
      closeAllowed.forEach(({ release }) => {
        release();
      });
      drainRejectors.forEach((reject) => {
        reject(
          Object.assign(new Error("the process exited"), { code: "ESRCH" }),
        );
      });
      await Promise.all(
        [...sourceFibers, ...drainFibers].map((fiber) =>
          Effect.runPromise(Fiber.interrupt(fiber)),
        ),
      );
      await Effect.runPromise(
        Effect.forEach(caretakers, Fiber.join, { discard: true }),
      );
    }
  });

  it("retains bounded open admission after interruption until the late handle closes exactly once", async () => {
    const admission = Semaphore.makeUnsafe(1);
    let activeHandles = 0;
    let maximumActiveHandles = 0;
    let resolveCloseStarted!: () => void;
    let settleClose!: () => void;
    let resolveOpen!: (handle: ProcfsFileHandle) => void;
    let resolveOpenStarted!: () => void;
    let resolveSecondOpenStarted!: () => void;
    let closeSettled = false;
    let secondOpenStartedBeforeCloseSettled = false;
    const closeStarted = new Promise<void>((resolve) => {
      resolveCloseStarted = resolve;
    });
    const pendingClose = new Promise<void>((resolve) => {
      settleClose = resolve;
    });
    const pendingOpen = new Promise<ProcfsFileHandle>((resolve) => {
      resolveOpen = resolve;
    });
    const openStarted = new Promise<void>((resolve) => {
      resolveOpenStarted = resolve;
    });
    const secondOpenStarted = new Promise<void>((resolve) => {
      resolveSecondOpenStarted = resolve;
    });
    const close = vi.fn(async () => {
      resolveCloseStarted();
      await pendingClose;
      activeHandles -= 1;
    });
    const read = vi.fn(() =>
      Promise.reject(new Error("a cancelled acquisition must never read")),
    );
    const handle = { close, read } as unknown as ProcfsFileHandle;
    const openFile = vi.fn(() => {
      if (openFile.mock.calls.length === 1) {
        resolveOpenStarted();
        return pendingOpen.then((opened) => {
          activeHandles += 1;
          maximumActiveHandles = Math.max(maximumActiveHandles, activeHandles);
          return opened;
        });
      }
      secondOpenStartedBeforeCloseSettled = !closeSettled;
      resolveSecondOpenStarted();
      return Promise.reject(
        Object.assign(new Error("the process exited"), { code: "ESRCH" }),
      );
    });
    const firstFiber = Effect.runFork(
      readLinuxProcessIdentityWithOpen(process.pid, openFile, {
        openAdmission: admission,
      }),
    );

    await withDeadline(openStarted);
    await withDeadline(Effect.runPromise(Fiber.interrupt(firstFiber)));
    expect(openFile).toHaveBeenCalledTimes(1);
    expect(close).not.toHaveBeenCalled();

    const cancelledWaiters = Array.from({ length: 4 }, () =>
      Effect.runFork(
        readLinuxProcessIdentityWithOpen(process.pid, openFile, {
          openAdmission: admission,
        }),
      ),
    );
    await Promise.all(
      cancelledWaiters.map((fiber) =>
        withDeadline(Effect.runPromise(Fiber.interrupt(fiber))),
      ),
    );
    expect(openFile).toHaveBeenCalledTimes(1);

    const secondFiber = Effect.runFork(
      Effect.result(
        readLinuxProcessIdentityWithOpen(process.pid, openFile, {
          openAdmission: admission,
        }),
      ),
    );
    expect(openFile).toHaveBeenCalledTimes(1);

    resolveOpen(handle);
    await withDeadline(closeStarted);
    expect(read).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalledTimes(1);

    await Effect.runPromise(
      admission.release(0).pipe(Effect.andThen(Effect.yieldNow)),
    );
    const callsBeforeCloseSettled = openFile.mock.calls.length;

    closeSettled = true;
    settleClose();
    await withDeadline(secondOpenStarted);
    const second = await withDeadline(
      Effect.runPromise(Fiber.join(secondFiber)),
    );
    expect(second).toMatchObject({
      _tag: "Failure",
      failure: "process_churn",
    });
    expect(openFile).toHaveBeenCalledTimes(2);
    expect(callsBeforeCloseSettled).toBe(1);
    expect(secondOpenStartedBeforeCloseSettled).toBe(false);
    expect(close).toHaveBeenCalledTimes(1);
    expect({ activeHandles, maximumActiveHandles }).toEqual({
      activeHandles: 0,
      maximumActiveHandles: 1,
    });
  });

  effectIt.effect(
    "applies the sampler deadline to a pending identity open",
    () =>
      Effect.gen(function* () {
        const admission = Semaphore.makeUnsafe(1);
        let resolveClose!: () => void;
        let resolveOpen!: (handle: ProcfsFileHandle) => void;
        const closeCompleted = new Promise<void>((resolve) => {
          resolveClose = resolve;
        });
        const pendingOpen = new Promise<ProcfsFileHandle>((resolve) => {
          resolveOpen = resolve;
        });
        const close = vi.fn(() => {
          resolveClose();
          return Promise.resolve();
        });
        const handle = {
          close,
          read: vi.fn(),
        } as unknown as ProcfsFileHandle;
        const openFile = vi.fn(() => pendingOpen);
        const fiber = yield* readLinuxProcessIdentityWithOpen(
          process.pid,
          openFile,
          { openAdmission: admission },
        ).pipe(Effect.result, Effect.forkChild({ startImmediately: true }));
        expect(openFile).toHaveBeenCalledTimes(1);

        yield* TestClock.adjust(processResourcePolicy.samplerDeadline);
        const result = yield* Fiber.join(fiber);
        expect(result).toMatchObject({
          _tag: "Failure",
          failure: "sampler_deadline",
        });

        resolveOpen(handle);
        yield* Effect.promise(() => closeCompleted);
        expect(close).toHaveBeenCalledTimes(1);
      }),
  );

  effectIt.effect(
    "returns at the deadline while the exact owned descriptor remains in a delayed read, then drains its caretaker and permit",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const directory = yield* Effect.acquireRelease(
            Effect.promise(() =>
              mkdtemp(join(tmpdir(), "maia-process-identity-")),
            ),
            (path) =>
              Effect.promise(() => rm(path, { force: true, recursive: true })),
          );
          const statPath = join(directory, "stat");
          yield* Effect.promise(() =>
            writeFile(statPath, linuxStat(process.pid, process.pid, 12_345n)),
          );
          const exactHandle = yield* Effect.acquireRelease(
            Effect.promise(() => open(statPath, "r")),
            (handle) =>
              handle.fd === -1
                ? Effect.void
                : Effect.promise(() => handle.close()),
          );
          const exactDescriptor = exactHandle.fd;
          expect(exactDescriptor).toBeGreaterThanOrEqual(0);
          const admission = Semaphore.makeUnsafe(1);
          const closeStarted = makeBarrier();
          const readStarted = makeBarrier();
          const readAllowed = makeBarrier();
          const readFinished = makeBarrier();
          const caretakers: Fiber.Fiber<void>[] = [];
          yield* Effect.addFinalizer(() =>
            Effect.sync(readAllowed.release).pipe(
              Effect.andThen(
                Effect.suspend(() =>
                  Effect.forEach(caretakers, Fiber.join, { discard: true }),
                ),
              ),
            ),
          );
          let readSettled = false;
          const close = vi.fn(async () => {
            closeStarted.release();
            await readAllowed.promise;
            await readFinished.promise;
            await exactHandle.close();
          });
          const read = vi.fn(async (output: Buffer) => {
            readStarted.release();
            await readAllowed.promise;
            try {
              return await exactHandle.read(output, 0, output.byteLength, 0);
            } finally {
              readSettled = true;
              readFinished.release();
            }
          });
          const controlledHandle = {
            close,
            read,
          } as unknown as ProcfsFileHandle;
          const fiber = yield* readLinuxProcessIdentityWithOpen(
            process.pid,
            () => Promise.resolve(controlledHandle),
            {
              observeCaretaker: (caretaker) => {
                caretakers.push(caretaker);
              },
              openAdmission: admission,
            },
          ).pipe(Effect.result, Effect.forkChild({ startImmediately: true }));

          yield* Effect.promise(() => readStarted.promise);
          const permitAvailableDuringRead = yield* admission.takeIfAvailable(1);
          if (permitAvailableDuringRead) yield* admission.release(1);
          expect(exactHandle.fd).toBe(exactDescriptor);
          expect(readSettled).toBe(false);

          yield* TestClock.adjust(processResourcePolicy.samplerDeadline);
          yield* Effect.promise(() => closeStarted.promise);
          const completion = yield* Fiber.join(fiber).pipe(
            Effect.timeoutOption("1 millis"),
            Effect.forkChild({ startImmediately: true }),
          );
          yield* TestClock.adjust("1 millis");
          const promptResult = yield* Fiber.join(completion);
          const permitAvailableAfterTimeout =
            yield* admission.takeIfAvailable(1);
          if (permitAvailableAfterTimeout) yield* admission.release(1);

          expect(permitAvailableDuringRead).toBe(false);
          expect(permitAvailableAfterTimeout).toBe(false);
          expect(promptResult).toMatchObject({
            _tag: "Some",
            value: { _tag: "Failure", failure: "sampler_deadline" },
          });
          expect(exactHandle.fd).toBe(exactDescriptor);
          expect(readSettled).toBe(false);
          expect(caretakers).toHaveLength(1);

          readAllowed.release();
          yield* Fiber.join(requiredAt(caretakers, 0));
          const finalResult = yield* Fiber.join(fiber);
          const permitRecovered = yield* admission.takeIfAvailable(1);
          if (permitRecovered) yield* admission.release(1);

          expect(finalResult).toMatchObject({
            _tag: "Failure",
            failure: "sampler_deadline",
          });
          expect(readSettled).toBe(true);
          expect(exactHandle.fd).toBe(-1);
          expect(permitRecovered).toBe(true);
          expect(read).toHaveBeenCalledTimes(1);
          expect(close).toHaveBeenCalledTimes(1);
        }),
      ),
  );

  effectIt.effect(
    "records only the fixed close-failure reason through production telemetry",
    () => {
      const logMessages: unknown[] = [];
      const logger = Logger.make(({ message }) => {
        logMessages.push(message);
      });
      return Effect.gen(function* () {
        yield* recordSamplerHandleCloseFailure();
        const snapshots = yield* Metric.snapshot;
        const snapshot = snapshots.find(
          ({ id }) => id === "maia_node_process_resource_outcomes_total",
        );
        expect(snapshot?.type).toBe("Frequency");
        if (snapshot?.type !== "Frequency") {
          return yield* Effect.die("missing process-resource frequency metric");
        }
        expect(
          snapshot.state.occurrences.get(
            "sampler_failed:sampler_handle_close_failed",
          ),
        ).toBe(1);
        expect(logMessages).toEqual([
          [
            "maia.node.process_resource_sampler_handle_close_failed",
            new Map<string, unknown>([
              ["reason", "sampler_handle_close_failed"],
            ]),
          ],
        ]);
      }).pipe(
        Effect.provide(Logger.layer([logger])),
        Effect.provideService(Metric.MetricRegistry, new Map()),
      );
    },
  );

  it.each([
    {
      closeFailure: () =>
        Promise.reject(revoked(new Error("sensitive close detail"))),
      name: "rejects",
    },
    {
      closeFailure: () => {
        throw revoked(new Error("sensitive close detail"));
      },
      name: "throws synchronously",
    },
  ])(
    "reports a late handle close that $name without leaking or defecting",
    async ({ closeFailure }) => {
      const admission = Semaphore.makeUnsafe(1);
      let resolveFailureObserved!: () => void;
      let resolveOpen!: (handle: ProcfsFileHandle) => void;
      let resolveOpenStarted!: () => void;
      const failureObserved = new Promise<void>((resolve) => {
        resolveFailureObserved = resolve;
      });
      const pendingOpen = new Promise<ProcfsFileHandle>((resolve) => {
        resolveOpen = resolve;
      });
      const openStarted = new Promise<void>((resolve) => {
        resolveOpenStarted = resolve;
      });
      const recordLateCloseFailure = vi.fn(() =>
        Effect.sync(resolveFailureObserved),
      );
      const close = vi.fn(closeFailure);
      const handle = {
        close,
        read: vi.fn(),
      } as unknown as ProcfsFileHandle;
      const options = {
        openAdmission: admission,
        recordLateCloseFailure: recordLateCloseFailure(),
      };
      const interrupted = Effect.runFork(
        readLinuxProcessIdentityWithOpen(
          process.pid,
          () => {
            resolveOpenStarted();
            return pendingOpen;
          },
          options,
        ),
      );

      await withDeadline(openStarted);
      await withDeadline(Effect.runPromise(Fiber.interrupt(interrupted)));
      resolveOpen(handle);
      await withDeadline(failureObserved);

      const followup = await withDeadline(
        Effect.runPromise(
          Effect.result(
            readLinuxProcessIdentityWithOpen(
              process.pid,
              () =>
                Promise.reject(
                  Object.assign(new Error("missing"), { code: "ENOENT" }),
                ),
              options,
            ),
          ),
        ),
      );
      expect(followup).toMatchObject({
        _tag: "Failure",
        failure: "process_churn",
      });
      expect(close).toHaveBeenCalledTimes(1);
      expect(recordLateCloseFailure).toHaveBeenCalledTimes(1);
    },
  );

  effectIt.effect(
    "reports a rejected normal close exactly once before restoring admission",
    () =>
      Effect.gen(function* () {
        const admission = Semaphore.makeUnsafe(1);
        const stat = Buffer.from(linuxStat(process.pid, process.pid, 12_345n));
        let closeFailureRecords = 0;
        const close = vi.fn(() =>
          Promise.reject(revoked(new Error("sensitive close detail"))),
        );
        const read = vi.fn((output: Buffer) => {
          stat.copy(output);
          return Promise.resolve({
            buffer: output,
            bytesRead: stat.byteLength,
          });
        });
        const handle = { close, read } as unknown as ProcfsFileHandle;
        const result = yield* Effect.result(
          readLinuxProcessIdentityWithOpen(
            process.pid,
            () => Promise.resolve(handle),
            {
              openAdmission: admission,
              recordHandleCloseFailure: Effect.sync(() => {
                closeFailureRecords += 1;
              }),
            },
          ),
        );
        const followup = yield* Effect.result(
          readLinuxProcessIdentityWithOpen(
            process.pid,
            () =>
              Promise.reject(
                Object.assign(new Error("missing"), { code: "ENOENT" }),
              ),
            { openAdmission: admission },
          ),
        );

        expect(result).toMatchObject({
          _tag: "Failure",
          failure: "sampler_handle_close_failed",
        });
        expect(followup).toMatchObject({
          _tag: "Failure",
          failure: "process_churn",
        });
        expect(close).toHaveBeenCalledTimes(1);
        expect(closeFailureRecords).toBe(1);
      }),
  );

  it.each([
    ["EACCES", "permission_denied"],
    ["EPERM", "permission_denied"],
    ["ENOENT", "process_churn"],
    ["ESRCH", "process_churn"],
  ] as const)(
    "classifies the exact supported own data-property code %s",
    async (code, expected) => {
      const failure = Object.defineProperty(new Error("failure"), "code", {
        value: code,
      });
      const result = await failureOf(() => Promise.reject(failure));
      expect(result).toMatchObject({ _tag: "Failure", failure: expected });
    },
  );

  it("does not enumerate or get a coded failure Proxy", async () => {
    const failure = new Proxy(
      Object.defineProperty(new Error("failure"), "code", {
        value: "EACCES",
      }),
      {
        get: () => {
          throw new Error("get must not run");
        },
        ownKeys: () => {
          throw new Error("ownKeys must not run");
        },
      },
    );
    const result = await failureOf(() => Promise.reject(failure));
    expect(result).toMatchObject({
      _tag: "Failure",
      failure: "permission_denied",
    });
  });

  it("does not execute a failure code getter", async () => {
    let getterExecutions = 0;
    const failure = Object.defineProperty(new Error("failure"), "code", {
      get: () => {
        getterExecutions += 1;
        throw new Error("code getter must not run");
      },
    });
    const result = await failureOf(() => Promise.reject(failure));
    expect(result).toMatchObject({
      _tag: "Failure",
      failure: "not_exposed",
    });
    expect(getterExecutions).toBe(0);
  });

  it.each([
    ["revoked", () => revoked(new Error("failure"))],
    [
      "throwing getOwnPropertyDescriptor",
      () =>
        new Proxy(new Error("failure"), {
          getOwnPropertyDescriptor: () => {
            throw new Error("descriptor unavailable");
          },
        }),
    ],
  ] as const)(
    "fails closed for a rejected %s Proxy",
    async (_name, makeFailure) => {
      const result = await failureOf(() => Promise.reject(makeFailure()));
      expect(result).toMatchObject({
        _tag: "Failure",
        failure: "not_exposed",
      });
    },
  );

  it("fails closed when the opener synchronously throws a revoked Proxy", async () => {
    const result = await failureOf(() => {
      throw revoked(new Error("failure"));
    });
    expect(result).toMatchObject({
      _tag: "Failure",
      failure: "not_exposed",
    });
  });

  it("classifies an exact supported code from a synchronous opener throw", async () => {
    const result = await failureOf(() => {
      throw Object.assign(new Error("permission denied"), { code: "EPERM" });
    });
    expect(result).toMatchObject({
      _tag: "Failure",
      failure: "permission_denied",
    });
  });

  it.runIf(process.platform === "linux")(
    "captures the live Linux PID, PGID, and start tick",
    async () => {
      const current = await Effect.runPromise(
        readLinuxProcessIdentity(process.pid),
      );
      const captured = await Effect.runPromise(
        captureLaunchLeaderIdentity(process.pid, current.processGroupId),
      );
      expect(captured).toEqual({
        platform: "linux",
        state: "available",
        value: current,
      });
    },
  );

  it.runIf(process.platform !== "linux")(
    "records when the platform cannot provide a stable launch identity",
    async () => {
      const captured = await Effect.runPromise(
        captureLaunchLeaderIdentity(process.pid, process.pid),
      );
      expect(captured).toEqual({
        platform: process.platform,
        reason: "platform_unsupported",
        state: "unavailable",
      });
    },
  );
});
