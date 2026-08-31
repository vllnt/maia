import { mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Cause, Effect, Exit, Fiber, Option } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect, it } from "vitest";

import { runSupervisedCli } from "./built-session-cli-supervisor.js";
import {
  BuiltSessionExecutionAuthority,
  type BuiltSessionInvocationRequest,
  type OfficialFakeControl,
  openBuiltSessionTestHarness,
} from "./built-session-execution-authority.js";
import { BuiltSessionAuthorityFailure } from "./built-session-execution-failure.js";
import {
  type BuiltSessionLifecycleEvent,
  describeBuiltSessionLifecycle,
  initialBuiltSessionLifecycle,
  isBuiltSessionLifecycleFinal,
  transitionBuiltSessionLifecycle,
} from "./built-session-execution-lifecycle.js";
import { inspectBuiltSessionStrongProvider } from "./built-session-execution-policy.js";
import type { FakeProviderScript } from "./built-session-execution-provider.js";
import {
  captureRootIdentity,
  rootIdentityMatches,
} from "./built-session-execution-record.js";

const requestOf = (
  extra: Partial<BuiltSessionInvocationRequest> = {},
): BuiltSessionInvocationRequest => ({
  allowTestProvider: true,
  cleanupReserveMilliseconds: 20,
  cliArguments: ["--json"],
  environment: {},
  maximumTotalMilliseconds: 80,
  maxOutputBytes: 1024,
  ownerKind: "built-session-cli",
  program: "/fake/maia",
  ...extra,
});

const withHarness = <TValue, TError>(
  script: FakeProviderScript,
  body: (input: {
    readonly authority: BuiltSessionExecutionAuthority["Service"];
    readonly control: OfficialFakeControl;
    readonly sessionAuthorityId: string;
  }) => Effect.Effect<TValue, TError>,
  options?: { readonly admissionPermits?: number },
): Effect.Effect<TValue, BuiltSessionAuthorityFailure | TError> =>
  Effect.gen(function* () {
    const harness = yield* openBuiltSessionTestHarness(script, options);
    return yield* Effect.gen(function* () {
      const authority = yield* BuiltSessionExecutionAuthority;
      const { sessionAuthorityId } = yield* authority.createSession({});
      return yield* body({
        authority,
        control: harness.control,
        sessionAuthorityId,
      });
    }).pipe(Effect.provide(harness.layer));
  });

const runInvocation = (
  script: FakeProviderScript,
  extra: Partial<BuiltSessionInvocationRequest> = {},
) =>
  withHarness(script, ({ authority, control, sessionAuthorityId }) =>
    Effect.gen(function* () {
      const exit = yield* authority
        .runInvocation(
          requestOf({
            ...extra,
            sessionAuthorityId: extra.sessionAuthorityId ?? sessionAuthorityId,
          }),
        )
        .pipe(Effect.exit);
      const ids = yield* authority.inspectSessionInvocations(
        extra.sessionAuthorityId ?? sessionAuthorityId,
      );
      const invocation =
        ids[0] === undefined
          ? undefined
          : yield* authority.inspectInvocation(ids[0]);
      return { control, exit, invocation, sessionAuthorityId };
    }),
  );

const failureReason = (
  exit: Exit.Exit<unknown, BuiltSessionAuthorityFailure>,
): string => {
  expect(Exit.isFailure(exit)).toBe(true);
  if (!Exit.isFailure(exit)) {
    throw new Error("Expected the built-session invocation to fail.");
  }
  const reason = Option.getOrUndefined(
    Cause.findErrorOption(exit.cause),
  )?.reason;
  if (reason === undefined) {
    throw new Error("Expected a typed built-session failure reason.");
  }
  return reason;
};

const required = <TValue>(value: TValue | undefined): TValue => {
  if (value === undefined) throw new Error("Expected a defined test value.");
  return value;
};

const runLifecycle = (events: readonly BuiltSessionLifecycleEvent[]) => {
  const initial = initialBuiltSessionLifecycle();
  return events.reduce((snapshot, event) => {
    const next = transitionBuiltSessionLifecycle(snapshot, event);
    expect(
      next,
      `${describeBuiltSessionLifecycle(snapshot)} -> ${event.type}`,
    ).toBeDefined();
    return required(next);
  }, initial);
};

describe("built-session execution lifecycle machine", () => {
  it("is monotonic through prepare, register, start, empty proof", () => {
    const snapshot = runLifecycle([
      { type: "validate" },
      { type: "acquire" },
      { type: "boundaryReady" },
      { type: "prepare" },
      { type: "prepared" },
      { type: "register" },
      { type: "start" },
      { type: "started" },
      { type: "exitObserved" },
      { type: "terminate" },
      { type: "waitEmpty" },
      { type: "emptyProven" },
    ]);
    expect(describeBuiltSessionLifecycle(snapshot)).toBe("empty_proven");
    expect(isBuiltSessionLifecycleFinal(snapshot)).toBe(true);
  });

  it("rejects START before registration", () => {
    const prepared = runLifecycle([
      { type: "validate" },
      { type: "acquire" },
      { type: "boundaryReady" },
      { type: "prepare" },
      { type: "prepared" },
    ]);
    expect(
      transitionBuiltSessionLifecycle(prepared, { type: "start" }),
    ).toBeUndefined();
    expect(
      transitionBuiltSessionLifecycle(prepared, { type: "register" }),
    ).toBeDefined();
  });

  it("cannot leave cleanup_unknown_fenced", () => {
    const fenced = runLifecycle([
      { type: "validate" },
      { type: "acquire" },
      { type: "boundaryReady" },
      { type: "fence" },
    ]);
    expect(describeBuiltSessionLifecycle(fenced)).toBe(
      "cleanup_unknown_fenced",
    );
    expect(
      transitionBuiltSessionLifecycle(fenced, { type: "emptyProven" }),
    ).toBeUndefined();
    expect(
      transitionBuiltSessionLifecycle(fenced, { type: "validate" }),
    ).toBeUndefined();
  });

  it("rejects before any target on the public unsupported path", () => {
    const snapshot = runLifecycle([{ type: "reject" }]);
    expect(describeBuiltSessionLifecycle(snapshot)).toBe("rejected_no_target");
  });
});

describe("built-session public platform gate", () => {
  it("returns platform_unsupported before a helper or target exists", async () => {
    const status = inspectBuiltSessionStrongProvider();
    expect(status.available).toBe(false);
    const result = await Effect.runPromise(
      runSupervisedCli({
        cliArguments: ["-e", "process.exit(0)"],
        deadlineMilliseconds: 50,
        environment: {},
        forceKillAfterMilliseconds: 10,
        maxOutputBytes: 1024,
        postKillWaitMilliseconds: 10,
        program: process.execPath,
        streamSettleMilliseconds: 10,
      }).pipe(Effect.exit),
    );
    expect(Exit.isFailure(result)).toBe(true);
    const failed = await Effect.runPromise(
      runSupervisedCli({
        cliArguments: [],
        deadlineMilliseconds: 50,
        environment: {},
        forceKillAfterMilliseconds: 10,
        maxOutputBytes: 64,
        postKillWaitMilliseconds: 10,
        program: process.execPath,
        streamSettleMilliseconds: 10,
      }).pipe(Effect.flip),
    );
    expect(failed).toBeInstanceOf(BuiltSessionAuthorityFailure);
    expect(failed.reason).toBe("platform_unsupported");
    expect(failed.helpersCreated).toBe(0);
    expect(failed.targetsCreated).toBe(0);
  });
});

describe("built-session official fake", () => {
  it("publishes a numeric result only after exact empty proof", async () => {
    const { control, exit } = await Effect.runPromise(
      runInvocation({ exitCode: 7 }, { maximumTotalMilliseconds: 500 }),
    );
    expect(Exit.isSuccess(exit)).toBe(true);
    const fake = await Effect.runPromise(control.inspect());
    expect(Exit.isSuccess(exit) ? exit.value.code : Number.NaN).toBe(7);
    expect(fake.targetsCreated).toBe(1);
    expect(fake.empty).toBe(true);
  });

  it("blocks modeled immediate escape until START because the target is stopped", async () => {
    const result = await Effect.runPromise(
      withHarness(
        {
          descendantAfterStart: true,
          emptyProof: "populated",
          heldGates: ["start"],
        },
        ({ authority, control, sessionAuthorityId }) =>
          Effect.gen(function* () {
            const fiber = yield* authority
              .runInvocation(requestOf({ sessionAuthorityId }))
              .pipe(Effect.forkChild);
            yield* control.awaitEvent("prepared");
            const mid = yield* control.inspect();
            expect(mid.prepared).toBe(true);
            expect(mid.started).toBe(false);
            yield* control.releaseGate("start");
            yield* Fiber.await(fiber);
            const ids =
              yield* authority.inspectSessionInvocations(sessionAuthorityId);
            const invocation = yield* authority.inspectInvocation(
              required(ids[0]),
            );
            return { invocation, started: (yield* control.inspect()).started };
          }),
      ),
    );
    expect(result.started).toBe(true);
    expect(result.invocation.lifecycle).toBe("cleanup_unknown_fenced");
    expect(result.invocation.sessionAuthorityId.startsWith("session_")).toBe(
      true,
    );
  });

  it("does not publish numeric success when a modeled descendant remains", async () => {
    const { exit } = await Effect.runPromise(
      runInvocation({
        descendantAfterStart: true,
        emptyProof: "populated",
        exitCode: 0,
      }),
    );
    expect(failureReason(exit)).toBe("cleanup_unknown");
  });

  it("does not publish cancelled until empty proof arrives", async () => {
    const { exit } = await Effect.runPromise(
      runInvocation(
        { emptyProof: "populated" },
        { abortSignal: AbortSignal.abort() },
      ),
    );
    expect(failureReason(exit)).toBe("cleanup_unknown");
  });

  it("does not publish cancelled while semantic exit observation is unresolved", async () => {
    const result = await Effect.runPromise(
      withHarness(
        { heldGates: ["exit"] },
        ({ authority, control, sessionAuthorityId }) =>
          Effect.gen(function* () {
            const abort = new AbortController();
            const fiber = yield* authority
              .runInvocation(
                requestOf({
                  abortSignal: abort.signal,
                  cleanupReserveMilliseconds: 200,
                  maximumTotalMilliseconds: 500,
                  sessionAuthorityId,
                }),
              )
              .pipe(Effect.forkChild);
            yield* control.awaitEvent("startedAndWaitingForExit");
            abort.abort();
            const exit = yield* Fiber.await(fiber);
            const fake = yield* control.inspect();
            const ids =
              yield* authority.inspectSessionInvocations(sessionAuthorityId);
            const invocation = yield* authority.inspectInvocation(
              required(ids[0]),
            );
            return { exit, fake, invocation };
          }),
      ),
    );
    expect(failureReason(result.exit)).toBe("cleanup_unknown");
    expect(result.invocation.directExitObserved).toBe(false);
    expect(result.invocation.startAcknowledged).toBe(true);
    expect(result.fake.terminateCalls).toBe(1);
    expect(result.fake.emptyProofCalls).toBe(1);
  });

  it("returns cleanup_unknown when START is lost", async () => {
    const { exit } = await Effect.runPromise(runInvocation({ start: "lost" }));
    expect(failureReason(exit)).toBe("cleanup_unknown");
  });

  it("returns cleanup_unknown on helper EOF before PREPARED", async () => {
    const { control, exit } = await Effect.runPromise(
      runInvocation({ helperEofAt: "before_prepared" }),
    );
    const fake = await Effect.runPromise(control.inspect());
    expect(failureReason(exit)).toBe("cleanup_unknown");
    expect(fake.targetsCreated).toBe(0);
    expect(fake.prepareCalls).toBe(0);
  });

  it("returns cleanup_unknown on helper EOF after PREPARED", async () => {
    const { exit } = await Effect.runPromise(
      runInvocation({ helperEofAt: "after_prepared" }),
    );
    expect(failureReason(exit)).toBe("cleanup_unknown");
  });

  it("returns cleanup_unknown on helper EOF during cleanup", async () => {
    const { exit } = await Effect.runPromise(
      runInvocation({ helperEofAt: "during_cleanup" }),
    );
    expect(failureReason(exit)).toBe("cleanup_unknown");
  });

  it("preserves stdout_failed when empty proof exists", async () => {
    const { exit } = await Effect.runPromise(
      runInvocation({ stdoutError: true }),
    );
    expect(failureReason(exit)).toBe("stdout_failed");
  });

  it("captures a provider defect and never leaves cleanup pending", async () => {
    const { exit, invocation } = await Effect.runPromise(
      runInvocation({ prepare: "defect" }),
    );
    expect(failureReason(exit)).toBe("cleanup_unknown");
    expect(invocation?.lifecycle).toBe("empty_proven");
  });

  it("releases twice without a second terminate or a new fence", async () => {
    const result = await Effect.runPromise(
      withHarness(
        { exitCode: 3 },
        ({ authority, control, sessionAuthorityId }) =>
          Effect.gen(function* () {
            const numeric = yield* authority.runInvocation(
              requestOf({ sessionAuthorityId }),
            );
            const ids =
              yield* authority.inspectSessionInvocations(sessionAuthorityId);
            const first = yield* authority.inspectInvocation(required(ids[0]));
            const firstFake = yield* control.inspect();
            yield* authority.release(required(ids[0]));
            const second = yield* authority.inspectInvocation(required(ids[0]));
            const secondFake = yield* control.inspect();
            return { first, firstFake, numeric, second, secondFake };
          }),
      ),
    );
    expect(result.numeric.code).toBe(3);
    expect(result.firstFake.terminateCalls).toBe(1);
    expect(result.secondFake.terminateCalls).toBe(1);
    expect(result.second.lifecycle).toBe(result.first.lifecycle);
    expect(result.second.lifecycle).toBe("empty_proven");
  });

  it("refuses a zero-remaining phase start", async () => {
    const exit = await Effect.runPromise(
      withHarness(
        { heldGates: ["prepare"] },
        ({ authority, control, sessionAuthorityId }) =>
          Effect.gen(function* () {
            const fiber = yield* authority
              .runInvocation(
                requestOf({
                  cleanupReserveMilliseconds: 20,
                  maximumTotalMilliseconds: 40,
                  sessionAuthorityId,
                }),
              )
              .pipe(Effect.forkChild);
            yield* control.awaitEvent("prepareEntered");
            yield* TestClock.adjust("40 millis");
            yield* control.releaseGate("prepare");
            return yield* Fiber.await(fiber);
          }),
      ).pipe(Effect.provide(TestClock.layer())),
    );
    expect(failureReason(exit)).toBe("deadline");
  });

  it("preserves the cleanup reserve so empty proof can still settle as deadline", async () => {
    const exit = await Effect.runPromise(
      withHarness(
        { heldGates: ["prepare"] },
        ({ authority, control, sessionAuthorityId }) =>
          Effect.gen(function* () {
            const fiber = yield* authority
              .runInvocation(
                requestOf({
                  cleanupReserveMilliseconds: 20,
                  maximumTotalMilliseconds: 40,
                  sessionAuthorityId,
                }),
              )
              .pipe(Effect.forkChild);
            yield* control.awaitEvent("prepareEntered");
            yield* TestClock.adjust("21 millis");
            yield* control.releaseGate("prepare");
            return yield* Fiber.await(fiber);
          }),
      ).pipe(Effect.provide(TestClock.layer())),
    );
    expect(failureReason(exit)).toBe("deadline");
  });

  it("does not multiply the public deadline across a held empty-proof seam", async () => {
    const exit = await Effect.runPromise(
      withHarness(
        { heldGates: ["empty"] },
        ({ authority, control, sessionAuthorityId }) =>
          Effect.gen(function* () {
            const fiber = yield* authority
              .runInvocation(
                requestOf({
                  cleanupReserveMilliseconds: 20,
                  maximumTotalMilliseconds: 40,
                  sessionAuthorityId,
                }),
              )
              .pipe(Effect.forkChild);
            yield* control.awaitEvent("emptyEntered");
            yield* TestClock.adjust("40 millis");
            yield* control.releaseGate("empty");
            return yield* Fiber.await(fiber);
          }),
      ).pipe(Effect.provide(TestClock.layer())),
    );
    expect(failureReason(exit)).toBe("cleanup_unknown");
  });
});

describe("built-session root identity", () => {
  it("refuses deletion when the recorded root becomes a symlink", async () => {
    const root = await mkdtemp(join(tmpdir(), "maia-auth-root-"));
    const target = await mkdtemp(join(tmpdir(), "maia-auth-target-"));
    try {
      const expected = captureRootIdentity(root);
      await rm(root, { force: true, recursive: true });
      await symlink(target, root);
      expect(rootIdentityMatches({ expected, rootPath: root })).toBe(false);
    } finally {
      await rm(root, { force: true, recursive: true });
      await rm(target, { force: true, recursive: true });
    }
  });
});

describe("built-session cancellation at lifecycle edges", () => {
  it("reclaims only the failed acquire controller and never terminates the sibling", async () => {
    const result = await Effect.runPromise(
      withHarness(
        { exitCode: 0, openDefectOnCall: 2 },
        ({ authority, control, sessionAuthorityId }) =>
          Effect.gen(function* () {
            yield* authority.runInvocation(requestOf({ sessionAuthorityId }));
            const afterFirst = yield* control.inspect();
            const secondExit = yield* authority
              .runInvocation(
                requestOf({
                  program: "/fake/maia-second",
                  sessionAuthorityId,
                }),
              )
              .pipe(Effect.exit);
            const fake = yield* control.inspect();
            return { afterFirst, fake, secondExit };
          }),
      ),
    );
    expect(result.afterFirst.terminateCalls).toBe(1);
    expect(result.afterFirst.reclaimedControllerIds).toHaveLength(0);
    expect(failureReason(result.secondExit)).toBe("cleanup_unknown");
    expect(result.fake.reclaimedControllerIds).toHaveLength(1);
    expect(result.fake.terminateCalls).toBe(1);
    expect(result.fake.terminatedControllerIds).not.toEqual(
      result.fake.reclaimedControllerIds,
    );
  });

  it("cancels before start and still finalizes", async () => {
    const { exit, invocation } = await Effect.runPromise(
      withHarness(
        { heldGates: ["start"] },
        ({ authority, control, sessionAuthorityId }) =>
          Effect.gen(function* () {
            const fiber = yield* authority
              .runInvocation(requestOf({ sessionAuthorityId }))
              .pipe(Effect.forkChild);
            yield* control.awaitEvent("prepared");
            yield* Fiber.interrupt(fiber);
            yield* control.releaseGate("start");
            const exit = yield* Fiber.await(fiber);
            const ids =
              yield* authority.inspectSessionInvocations(sessionAuthorityId);
            const invocation = yield* authority.inspectInvocation(
              required(ids[0]),
            );
            return { exit, invocation };
          }),
      ),
    );
    expect(failureReason(exit)).toBe("cleanup_unknown");
    expect(invocation.startDispatched).toBe(true);
    expect(invocation.startAcknowledged).toBe(false);
    expect(invocation.lifecycle).toBe("empty_proven");
  });
});

describe("built-session receipt and deadline counterexamples", () => {
  it("rejects a forged prepared boundary identity and never publishes numeric success", async () => {
    const { control, exit, invocation } = await Effect.runPromise(
      runInvocation({ exitCode: 7, identityMismatch: true }),
    );
    const fake = await Effect.runPromise(control.inspect());
    expect(failureReason(exit)).toBe("cleanup_unknown");
    expect(invocation?.registrationAttestation).toBeUndefined();
    expect(fake.terminateCalls).toBe(1);
  });

  it("rejects populated:1 empty proof and never publishes numeric success", async () => {
    const { exit, invocation } = await Effect.runPromise(
      runInvocation({ exitCode: 7, populatedEmpty: true }),
    );
    expect(failureReason(exit)).toBe("cleanup_unknown");
    expect(invocation?.lifecycle).toBe("cleanup_unknown_fenced");
  });

  it("rejects a post-deadline empty receipt", async () => {
    const { exit } = await Effect.runPromise(
      runInvocation({ exitCode: 0, postDeadline: true }),
    );
    expect(failureReason(exit)).toBe("cleanup_unknown");
  });

  it("times out a never-completing acquire without leaking a published handle", async () => {
    const result = await Effect.runPromise(
      withHarness(
        { open: "never" },
        ({ authority, control, sessionAuthorityId }) =>
          Effect.gen(function* () {
            const fiber = yield* authority
              .runInvocation(requestOf({ sessionAuthorityId }))
              .pipe(Effect.forkChild);
            yield* control.awaitEvent("acquireEntered");
            yield* TestClock.adjust("80 millis");
            const exit = yield* Fiber.await(fiber);
            const fake = yield* control.inspect();
            const ids =
              yield* authority.inspectSessionInvocations(sessionAuthorityId);
            const invocation = yield* authority.inspectInvocation(
              required(ids[0]),
            );
            return { exit, fake, invocation };
          }),
      ).pipe(Effect.provide(TestClock.layer())),
    );
    expect(failureReason(result.exit)).toBe("deadline");
    expect(result.fake.helpersCreated).toBe(0);
    expect(result.invocation.handlePublished).toBe(false);
    expect(result.invocation.lifecycle).not.toBe("boundary_acquiring");
  });

  it("treats a lost START acknowledgement after dispatch as cleanup_unknown", async () => {
    const { control, exit, invocation } = await Effect.runPromise(
      runInvocation({ exitCode: 0, start: "lost" }),
    );
    const fake = await Effect.runPromise(control.inspect());
    expect(failureReason(exit)).toBe("cleanup_unknown");
    expect(invocation?.startDispatched).toBe(true);
    expect(invocation?.startAcknowledged).toBe(false);
    expect(fake.startCalls).toBe(0);
  });

  it("times out after START is sent but before the ack is accepted", async () => {
    const result = await Effect.runPromise(
      withHarness(
        { heldGates: ["startAck"] },
        ({ authority, control, sessionAuthorityId }) =>
          Effect.gen(function* () {
            const fiber = yield* authority
              .runInvocation(requestOf({ sessionAuthorityId }))
              .pipe(Effect.forkChild);
            yield* control.awaitEvent("startDispatched");
            expect((yield* control.inspect()).started).toBe(true);
            yield* TestClock.adjust("80 millis");
            yield* control.releaseGate("startAck");
            const exit = yield* Fiber.await(fiber);
            const ids =
              yield* authority.inspectSessionInvocations(sessionAuthorityId);
            const invocation = yield* authority.inspectInvocation(
              required(ids[0]),
            );
            const fake = yield* control.inspect();
            return { exit, fake, invocation };
          }),
      ).pipe(Effect.provide(TestClock.layer())),
    );
    expect(failureReason(result.exit)).toBe("cleanup_unknown");
    expect(result.invocation.startDispatched).toBe(true);
    expect(result.invocation.startAcknowledged).toBe(false);
    expect(result.fake.terminateCalls).toBe(1);
  });

  it("releases short admission before provider execution", async () => {
    const result = await Effect.runPromise(
      withHarness(
        { heldGates: ["prepare"] },
        ({ authority, control, sessionAuthorityId }) =>
          Effect.gen(function* () {
            const first = yield* authority
              .runInvocation(
                requestOf({
                  cleanupReserveMilliseconds: 600,
                  maximumTotalMilliseconds: 10_000,
                  sessionAuthorityId,
                }),
              )
              .pipe(Effect.forkChild);
            yield* control.awaitEvent("prepareEntered");
            expect((yield* control.inspect()).acquireCalls).toBe(1);
            const second = yield* authority
              .runInvocation(
                requestOf({
                  cleanupReserveMilliseconds: 20,
                  maximumTotalMilliseconds: 40,
                  sessionAuthorityId,
                }),
              )
              .pipe(Effect.forkChild);
            yield* TestClock.adjust("50 millis");
            const secondExit = yield* Fiber.await(second);
            yield* control.releaseGate("prepare");
            yield* Fiber.await(first);
            return {
              acquireCalls: (yield* control.inspect()).acquireCalls,
              secondExit,
            };
          }),
        { admissionPermits: 1 },
      ).pipe(Effect.provide(TestClock.layer())),
    );
    expect(failureReason(result.secondExit)).toBe("deadline");
    expect(result.acquireCalls).toBe(2);
  });

  it("reclaims an acquire defect before handle publication", async () => {
    const { control, exit, invocation } = await Effect.runPromise(
      runInvocation({ open: "defect" }),
    );
    const fake = await Effect.runPromise(control.inspect());
    expect(failureReason(exit)).toBe("cleanup_unknown");
    expect(invocation?.handlePublished).toBe(false);
    expect(fake.helpersCreated).toBe(0);
    expect(fake.acquireCalls).toBe(0);
    expect(fake.terminateCalls).toBe(0);
    expect(fake.reclaimedControllerIds).toHaveLength(1);
    expect(invocation?.lifecycle).toBe("rejected_no_target");
  });

  it("settles a never-returning unpublished reclaim without stranding release", async () => {
    const result = await Effect.runPromise(
      withHarness(
        { open: "defect", reclaim: "never" },
        ({ authority, control, sessionAuthorityId }) =>
          Effect.gen(function* () {
            const fiber = yield* authority
              .runInvocation(requestOf({ sessionAuthorityId }))
              .pipe(Effect.forkChild);
            yield* control.awaitEvent("acquireEntered");
            const ids =
              yield* authority.inspectSessionInvocations(sessionAuthorityId);
            const second = yield* authority
              .release(required(ids[0]))
              .pipe(Effect.forkChild);
            yield* TestClock.adjust("80 millis");
            const exit = yield* Fiber.await(fiber);
            yield* Fiber.join(second);
            const invocation = yield* authority.inspectInvocation(
              required(ids[0]),
            );
            const session = yield* authority.inspectSession(sessionAuthorityId);
            const registry = yield* authority.inspectReleaseRegistry();
            return {
              exit,
              fake: yield* control.inspect(),
              invocation,
              registry,
              session,
            };
          }),
      ).pipe(Effect.provide(TestClock.layer())),
    );
    expect(failureReason(result.exit)).toBe("cleanup_unknown");
    expect(result.fake.reclaimCalls).toBe(1);
    expect(result.invocation.releaseStarted).toBe(true);
    expect(result.invocation.releaseCompleted).toBe(true);
    expect(result.invocation.handlePublished).toBe(false);
    expect(result.registry).toEqual({ latches: 0, scopes: 0 });
    expect(result.session.cleanupActive).toBe(0);
  });

  it("settles a defecting unpublished reclaim without stranding the latch", async () => {
    const { control, exit, invocation } = await Effect.runPromise(
      runInvocation({ open: "defect", reclaim: "defect" }),
    );
    const fake = await Effect.runPromise(control.inspect());
    expect(failureReason(exit)).toBe("cleanup_unknown");
    expect(fake.reclaimCalls).toBe(1);
    expect(invocation?.releaseCompleted).toBe(true);
    expect(invocation?.handlePublished).toBe(false);
  });

  it("rejects a 0ms public budget before any provider work", async () => {
    const { control, exit, invocation } = await Effect.runPromise(
      runInvocation(
        {},
        {
          cleanupReserveMilliseconds: 20,
          maximumTotalMilliseconds: 20,
        },
      ),
    );
    const fake = await Effect.runPromise(control.inspect());
    expect(failureReason(exit)).toBe("spawn");
    expect(fake.acquireCalls).toBe(0);
    expect(invocation).toBeUndefined();
  });

  it("rejects a 1ms remaining primary budget as deadline without publishing success", async () => {
    const exit = await Effect.runPromise(
      withHarness(
        { heldGates: ["prepare"] },
        ({ authority, control, sessionAuthorityId }) =>
          Effect.gen(function* () {
            const fiber = yield* authority
              .runInvocation(
                requestOf({
                  cleanupReserveMilliseconds: 1,
                  maximumTotalMilliseconds: 2,
                  sessionAuthorityId,
                }),
              )
              .pipe(Effect.forkChild);
            yield* control.awaitEvent("prepareEntered");
            yield* TestClock.adjust("2 millis");
            yield* control.releaseGate("prepare");
            return yield* Fiber.await(fiber);
          }),
      ).pipe(Effect.provide(TestClock.layer())),
    );
    expect(failureReason(exit)).toBe("deadline");
  });

  it("settles stdout through maxOutputBytes on the authority record", async () => {
    const { exit, invocation } = await Effect.runPromise(
      runInvocation(
        { exitCode: 0, stdout: "abcdefghijklmnopqrstuvwxyz" },
        { maxOutputBytes: 4 },
      ),
    );
    expect(Exit.isSuccess(exit)).toBe(true);
    expect(invocation?.stdout).toBe("abcd");
  });
});

describe("built-session session binding and release latch", () => {
  it("keeps one session record for two qualified invocations on the same fixture", async () => {
    const result = await Effect.runPromise(
      withHarness({ exitCode: 0 }, ({ authority, sessionAuthorityId }) =>
        Effect.gen(function* () {
          yield* authority.runInvocation(requestOf({ sessionAuthorityId }));
          yield* authority.runInvocation(requestOf({ sessionAuthorityId }));
          const ids =
            yield* authority.inspectSessionInvocations(sessionAuthorityId);
          return { invocations: ids.length, sessionId: sessionAuthorityId };
        }),
      ),
    );
    expect(result.invocations).toBe(2);
    expect(result.sessionId.startsWith("session_")).toBe(true);
  });

  it("rejects qualified execution when the sessionAuthorityId is missing", async () => {
    const exit = await Effect.runPromise(
      withHarness({}, ({ authority }) =>
        authority.runInvocation(requestOf()).pipe(Effect.exit),
      ),
    );
    expect(failureReason(exit)).toBe("spawn");
  });

  it("rejects qualified execution when the root does not match the session", async () => {
    const exit = await Effect.runPromise(
      withHarness({}, ({ authority, sessionAuthorityId }) =>
        authority
          .runInvocation(
            requestOf({
              rootPath: "/tmp/maia-session-b",
              sessionAuthorityId,
            }),
          )
          .pipe(Effect.exit),
      ),
    );
    expect(failureReason(exit)).toBe("spawn");
  });

  it("waits on the first release latch instead of reconstructing a fake cleanup", async () => {
    const result = await Effect.runPromise(
      withHarness(
        { exitCode: 0, heldGates: ["terminate"] },
        ({ authority, control, sessionAuthorityId }) =>
          Effect.gen(function* () {
            const fiber = yield* authority
              .runInvocation(requestOf({ sessionAuthorityId }))
              .pipe(Effect.forkChild);
            yield* control.awaitEvent("terminateEntered");
            const ids =
              yield* authority.inspectSessionInvocations(sessionAuthorityId);
            const second = yield* authority
              .release(required(ids[0]))
              .pipe(Effect.forkChild);
            expect((yield* control.inspect()).terminateCalls).toBe(0);
            yield* control.releaseGate("terminate");
            yield* Fiber.join(fiber);
            yield* Fiber.join(second);
            const invocation = yield* authority.inspectInvocation(
              required(ids[0]),
            );
            return {
              lifecycle: invocation.lifecycle,
              terminateCalls: (yield* control.inspect()).terminateCalls,
            };
          }),
      ),
    );
    expect(result.terminateCalls).toBe(1);
    expect(result.lifecycle).toBe("empty_proven");
  });

  it("keeps raw env, stdin, and AbortSignal out of the serialized snapshot", async () => {
    const secretEnvironment = "raw-sentinel-env-value";
    const secretStdin = "raw-sentinel-stdin-value";
    const { invocation } = await Effect.runPromise(
      runInvocation(
        { exitCode: 0 },
        {
          abortSignal: new AbortController().signal,
          environment: { ["MAIA_TEST_SECRET"]: secretEnvironment },
          stdin: secretStdin,
        },
      ),
    );
    const serialized = JSON.stringify(invocation);
    expect(serialized.includes(secretEnvironment)).toBe(false);
    expect(serialized.includes(secretStdin)).toBe(false);
    expect(serialized.includes("AbortSignal")).toBe(false);
  });
});
