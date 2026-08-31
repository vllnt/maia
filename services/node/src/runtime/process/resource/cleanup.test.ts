import type { ChildProcess } from "node:child_process";
import { PassThrough } from "node:stream";

import { Deferred, Effect, Semaphore } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { NodeRuntimeError } from "../../errors.js";

import {
  releaseAdmission,
  releaseEntryWithRetry,
  requireAdmission,
} from "./cleanup.js";
import type { RegisteredProcessResourceLaunchRequest } from "./contract.js";
import type { ManagedEntry, ManagerState } from "./managed-tree.js";
import { processResourcePolicy } from "./policy.js";
import { createInitialSnapshot } from "./snapshot.js";

const request: RegisteredProcessResourceLaunchRequest = {
  arguments_: [],
  environment: {},
  executable: process.execPath,
  limits: {
    maximumCpuTimeMilliseconds: 60_000,
    maximumMemoryBytes: 512 * 1024 * 1024,
    maximumProcessCount: 8,
    maximumWallTimeMilliseconds: 60_000,
  },
  owner: { commandId: "command_cleanup", kind: "codex-probe" },
  selectedTier: "vouched_runtime",
  standardInput: "ignore",
  streamLimits: {
    maximumDataChunkBytes: 16 * 1024,
    maximumPendingInputBytes: 64 * 1024,
    maximumPendingOutputBytes: 256 * 1024,
  },
  workingDirectory: process.cwd(),
};

const makeFixture = Effect.fn("ProcessResourceManagerTest.makeFixture")(
  function* (exited: boolean) {
    const admission = yield* Semaphore.make(1);
    const permit = yield* requireAdmission(admission);
    const nullValue: null = JSON.parse("null");
    const events = new EventTarget();
    const child = {
      exitCode: exited ? 0 : nullValue,
      off: (event: string, listener: () => void): void => {
        events.removeEventListener(event, listener);
      },
      once: (event: string, listener: () => void): void => {
        events.addEventListener(event, listener, { once: true });
      },
      signalCode: nullValue,
      stdio: [
        new PassThrough(),
        new PassThrough(),
        new PassThrough(),
        new PassThrough(),
      ],
    };
    const partial = {
      child: child as unknown as ChildProcess,
      cleanupAttempts: 0,
      cleanupCompleted: Deferred.makeUnsafe<NodeRuntimeError | undefined>(),
      cleanupStarted: false,
      leaderIdentity: {
        platform: "linux" as const,
        state: "available" as const,
        value: { processGroupId: 41, processId: 41, startTimeTicks: 1n },
      },
      permit,
      processGroupId: 41,
      recent: [],
      request,
      startedAtNanos: 0n,
      trackedMembers: new Map(),
      treeId: "process_cleanup_test",
    };
    const entry: ManagedEntry = {
      ...partial,
      latest: createInitialSnapshot(partial, {
        currentTimeMillis: 0,
        monotonicTimeNanos: 0n,
      }),
    };
    entry.recent.push(entry.latest);
    const state: ManagerState = { admission, entries: new Map() };
    state.entries.set(entry.treeId, entry);
    return { child, entry, state };
  },
);

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("process resource cleanup fail-closed authority", () => {
  it("owns a stuck-child deadline without waiting for loser interruption", async () => {
    vi.useFakeTimers();
    const { child, entry, state } = await Effect.runPromise(makeFixture(false));
    const completion = Effect.runPromise(
      Effect.result(releaseEntryWithRetry(state, entry, "manual")),
    );
    await vi.advanceTimersByTimeAsync(
      processResourcePolicy.cleanupDeadlineMilliseconds,
    );
    await vi.advanceTimersByTimeAsync(
      processResourcePolicy.cleanupDeadlineMilliseconds,
    );
    const result = await completion;
    expect(result).toMatchObject({ _tag: "Failure" });
    expect(entry.cleanupAttempts).toBe(2);
    expect(entry.latest.cleanup).toEqual({
      reason: "manual",
      state: "cleanup_unknown",
    });
    expect(entry.permit).toEqual({ cleanupUnknown: true, released: false });
    expect(state.entries.has(entry.treeId)).toBe(true);
    expect(child.stdio.every((stream) => stream.destroyed)).toBe(true);
  });

  it("never sends a numeric signal after an identity check", async () => {
    const kill = vi.spyOn(process, "kill");
    const { entry, state } = await Effect.runPromise(makeFixture(true));
    const result = await Effect.runPromise(
      Effect.result(releaseEntryWithRetry(state, entry, "leader_exited")),
    );
    expect(result).toMatchObject({ _tag: "Failure" });
    expect(kill).not.toHaveBeenCalled();
    expect(entry.latest.cleanup).toEqual({
      reason: "leader_exited",
      state: "cleanup_unknown",
    });
  });

  it("shares the bounded attempts across concurrent cleanup callers", async () => {
    const { entry, state } = await Effect.runPromise(makeFixture(true));
    const results = await Effect.runPromise(
      Effect.all(
        [
          Effect.result(releaseEntryWithRetry(state, entry, "manual")),
          Effect.result(
            releaseEntryWithRetry(state, entry, "manager_scope_closed"),
          ),
        ],
        { concurrency: "unbounded" },
      ),
    );
    expect(results.every((result) => result._tag === "Failure")).toBe(true);
    expect(entry.cleanupAttempts).toBe(
      processResourcePolicy.maximumCleanupAttempts,
    );
    expect(entry.latest.cleanup).toEqual({
      reason: "manual",
      state: "cleanup_unknown",
    });
  });

  it("does not release admission for an unproven cleanup", async () => {
    const { entry, state } = await Effect.runPromise(makeFixture(true));
    await Effect.runPromise(
      Effect.result(releaseEntryWithRetry(state, entry, "manual")),
    );
    const unavailable = await Effect.runPromise(
      Effect.result(requireAdmission(state.admission)),
    );
    expect(unavailable).toMatchObject({ _tag: "Failure" });
    entry.permit.cleanupUnknown = false;
    await Effect.runPromise(releaseAdmission(state.admission, entry.permit));
    const recovered = await Effect.runPromise(
      requireAdmission(state.admission),
    );
    await Effect.runPromise(releaseAdmission(state.admission, recovered));
  });
});
