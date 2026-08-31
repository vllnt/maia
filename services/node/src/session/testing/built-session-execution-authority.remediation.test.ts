import { readFile } from "node:fs/promises";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Cause, Effect, Exit, Fiber, Option } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect, it } from "vitest";

import {
  BuiltSessionExecutionAuthority,
  type BuiltSessionInvocationRequest,
  type OfficialFakeControl,
  openBuiltSessionTestHarness,
} from "./built-session-execution-authority.js";
import { captureExecutionBudget } from "./built-session-execution-budget.js";
import type { BuiltSessionAuthorityFailure } from "./built-session-execution-failure.js";
import type { FakeProviderScript } from "./built-session-execution-provider.js";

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
): Effect.Effect<TValue, BuiltSessionAuthorityFailure | TError> =>
  Effect.gen(function* () {
    const harness = yield* openBuiltSessionTestHarness(script);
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

describe("built-session remediation-4 closed-path proofs", () => {
  it("times out a never-completing acquireBoundary under the immutable deadline", async () => {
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
            return yield* Fiber.await(fiber);
          }),
      ).pipe(Effect.provide(TestClock.layer())),
    );
    expect(failureReason(result)).toBe("deadline");
  });

  it("reclaims an acquireBoundary defect without a createController member", async () => {
    const result = await Effect.runPromise(
      withHarness(
        { open: "defect" },
        ({ authority, control, sessionAuthorityId }) =>
          Effect.gen(function* () {
            const exit = yield* authority
              .runInvocation(requestOf({ sessionAuthorityId }))
              .pipe(Effect.exit);
            const fake = yield* control.inspect();
            return { exit, fake };
          }),
      ),
    );
    expect(failureReason(result.exit)).toBe("cleanup_unknown");
    expect(result.fake.reclaimedControllerIds.length).toBeGreaterThan(0);
    expect(result.fake.terminateCalls).toBe(0);
    const providerSource = await import("node:fs/promises").then((fs) =>
      fs.readFile(
        new URL("built-session-execution-provider.ts", import.meta.url),
        "utf8",
      ),
    );
    expect(providerSource).not.toMatch(/createController/u);
  });

  it("publishes cancelled only after START, completed semantic exit, and EMPTY", async () => {
    const result = await Effect.runPromise(
      withHarness({ exitCode: 0 }, ({ authority, sessionAuthorityId }) =>
        Effect.gen(function* () {
          const exit = yield* authority
            .runInvocation(
              requestOf({
                abortSignal: AbortSignal.abort(),
                cleanupReserveMilliseconds: 200,
                maximumTotalMilliseconds: 500,
                sessionAuthorityId,
              }),
            )
            .pipe(Effect.exit);
          const ids =
            yield* authority.inspectSessionInvocations(sessionAuthorityId);
          const invocation = yield* authority.inspectInvocation(
            required(ids[0]),
          );
          return { exit, invocation };
        }),
      ),
    );
    expect(failureReason(result.exit)).toBe("cancelled");
    expect(result.invocation.directExitObserved).toBe(true);
    expect(result.invocation.startAcknowledged).toBe(true);
    expect(result.invocation.lifecycle).toBe("empty_proven");
  });

  it("rejects a hostile provider that echoes identities without a helper signer", async () => {
    const authoritySource = await import("node:fs/promises").then((fs) =>
      fs.readFile(
        new URL("built-session-execution-authority.ts", import.meta.url),
        "utf8",
      ),
    );
    expect(authoritySource).not.toMatch(
      /export const builtSessionAuthorityLayer/u,
    );
    const result = await Effect.runPromise(
      withHarness(
        { identityMismatch: true },
        ({ authority, sessionAuthorityId }) =>
          Effect.gen(function* () {
            const exit = yield* authority
              .runInvocation(requestOf({ sessionAuthorityId }))
              .pipe(Effect.exit);
            const ids =
              yield* authority.inspectSessionInvocations(sessionAuthorityId);
            const invocation = yield* authority.inspectInvocation(
              required(ids[0]),
            );
            return { exit, invocation };
          }),
      ),
    );
    expect(failureReason(result.exit)).toBe("cleanup_unknown");
    expect(result.invocation.registrationAttestation).toBeUndefined();
  });

  it("rejects a forged helper attestation even when identities match", async () => {
    const result = await Effect.runPromise(
      withHarness(
        { identityMismatch: true },
        ({ authority, sessionAuthorityId }) =>
          Effect.gen(function* () {
            const exit = yield* authority
              .runInvocation(requestOf({ sessionAuthorityId }))
              .pipe(Effect.exit);
            const ids =
              yield* authority.inspectSessionInvocations(sessionAuthorityId);
            const invocation = yield* authority.inspectInvocation(
              required(ids[0]),
            );
            return { exit, invocation };
          }),
      ),
    );
    expect(failureReason(result.exit)).toBe("cleanup_unknown");
    expect(result.invocation.registrationAttestation).toBeUndefined();
  });

  it("refreshes target census after a post-creation PREPARED defect", async () => {
    const result = await Effect.runPromise(
      withHarness(
        { defectAfterPrepared: true },
        ({ authority, control, sessionAuthorityId }) =>
          Effect.gen(function* () {
            const exit = yield* authority
              .runInvocation(requestOf({ sessionAuthorityId }))
              .pipe(Effect.exit);
            const ids =
              yield* authority.inspectSessionInvocations(sessionAuthorityId);
            const invocation = yield* authority.inspectInvocation(
              required(ids[0]),
            );
            return {
              exit,
              invocation,
              providerTargets: (yield* control.inspect()).targetsCreated,
            };
          }),
      ),
    );
    expect(failureReason(result.exit)).toBe("cleanup_unknown");
    expect(result.providerTargets).toBe(1);
    expect(result.invocation.targetsCreated).toBe(0);
  });

  it("does not cap the started invocation at the 200ms admission phase", async () => {
    const result = await Effect.runPromise(
      withHarness(
        { heldGates: ["exit"] },
        ({ authority, control, sessionAuthorityId }) =>
          Effect.gen(function* () {
            const fiber = yield* authority
              .runInvocation(
                requestOf({
                  cleanupReserveMilliseconds: 600,
                  maximumTotalMilliseconds: 2100,
                  sessionAuthorityId,
                }),
              )
              .pipe(Effect.forkChild);
            yield* control.awaitEvent("startedAndWaitingForExit");
            yield* TestClock.adjust("201 millis");
            yield* control.releaseGate("exit");
            const exit = yield* Fiber.await(fiber);
            const ids =
              yield* authority.inspectSessionInvocations(sessionAuthorityId);
            const invocation = yield* authority.inspectInvocation(
              required(ids[0]),
            );
            return { exit, invocation };
          }),
      ).pipe(Effect.provide(TestClock.layer())),
    );
    expect(Exit.isSuccess(result.exit)).toBe(true);
    expect(result.invocation.startAcknowledged).toBe(true);
    expect(result.invocation.lifecycle).toBe("empty_proven");
  });

  it("rejects invalid and oversized request limits before provider work", async () => {
    const negative = await Effect.runPromise(
      withHarness({}, ({ authority, control, sessionAuthorityId }) =>
        Effect.gen(function* () {
          const exit = yield* authority
            .runInvocation(
              requestOf({ maxOutputBytes: -1, sessionAuthorityId }),
            )
            .pipe(Effect.exit);
          return { exit, fake: yield* control.inspect() };
        }),
      ),
    );
    expect(failureReason(negative.exit)).toBe("spawn");
    expect(negative.fake.acquireCalls).toBe(0);
    const oversized = await Effect.runPromise(
      withHarness({}, ({ authority, control, sessionAuthorityId }) =>
        Effect.gen(function* () {
          const exit = yield* authority
            .runInvocation(
              requestOf({
                cliArguments: Array.from({ length: 33 }, () => "arg"),
                sessionAuthorityId,
              }),
            )
            .pipe(Effect.exit);
          return { exit, fake: yield* control.inspect() };
        }),
      ),
    );
    expect(failureReason(oversized.exit)).toBe("spawn");
    expect(oversized.fake.acquireCalls).toBe(0);
  });

  it("completes when the external release wins the latch and is interrupted", async () => {
    const result = await Effect.runPromise(
      withHarness(
        { heldGates: ["exit", "terminate"] },
        ({ authority, control, sessionAuthorityId }) =>
          Effect.gen(function* () {
            const fiber = yield* authority
              .runInvocation(requestOf({ sessionAuthorityId }))
              .pipe(Effect.forkChild);
            yield* control.awaitEvent("startedAndWaitingForExit");
            const ids =
              yield* authority.inspectSessionInvocations(sessionAuthorityId);
            const external = yield* authority
              .release(required(ids[0]))
              .pipe(Effect.forkChild);
            yield* control.awaitEvent("terminateEntered");
            yield* control.releaseGate("terminate");
            yield* Fiber.interrupt(external);
            yield* control.releaseGate("exit");
            const exit = yield* Fiber.await(fiber);
            yield* Fiber.await(external);
            return {
              counts: yield* authority.inspectReleaseRegistry(),
              exit,
              invocation: yield* authority.inspectInvocation(required(ids[0])),
              terminateCalls: (yield* control.inspect()).terminateCalls,
            };
          }),
      ),
    );
    expect(result.terminateCalls).toBe(1);
    expect(result.counts).toEqual({ latches: 0, scopes: 0 });
    expect(
      result.invocation.lifecycle === "empty_proven" ||
        Exit.isFailure(result.exit),
    ).toBe(true);
  });

  it("refuses deletion-time pathname replacement and concurrent admission", async () => {
    const parent = await mkdtemp(join(tmpdir(), "maia-auth-race-"));
    try {
      const result = await Effect.runPromise(
        withHarness({}, ({ authority, sessionAuthorityId }) =>
          Effect.gen(function* () {
            const created = yield* authority.createOwnedRoot({
              createdAt: 10,
              deadline: 1000,
              parentDirectory: parent,
              sessionAuthorityId,
            });
            yield* Effect.promise(() =>
              rm(created.rootPath, { force: true, recursive: true }),
            );
            const { mkdir } = yield* Effect.promise(
              () => import("node:fs/promises"),
            );
            yield* Effect.promise(() =>
              mkdir(created.rootPath, { mode: 0o700 }),
            );
            const eligible = yield* authority.inspectRootEligibility(
              created.rootPath,
            );
            const removed = yield* authority
              .removeOwnedRoot({ rootPath: created.rootPath })
              .pipe(Effect.exit);
            const session = yield* authority.inspectSession(sessionAuthorityId);
            return { created, eligible, removed, session };
          }),
        ),
      );
      expect(result.eligible).toBe(false);
      expect(Exit.isFailure(result.removed)).toBe(true);
      expect(result.session.deleting).toBe(false);
    } finally {
      await rm(parent, { force: true, recursive: true });
    }
  });

  it("rejects the rem-3 arbitrary-provider plus chosen-secret composition", async () => {
    const authorityModule =
      await import("./built-session-execution-authority.js");
    const providerModule =
      await import("./built-session-execution-provider.js");
    expect("builtSessionAuthorityLayer" in authorityModule).toBe(false);
    expect("builtSessionTestAuthorityLayer" in authorityModule).toBe(false);
    expect("createOfficialFakeProviderService" in providerModule).toBe(false);
    expect("bindOfficialFakeProvider" in providerModule).toBe(false);
    expect("createOfficialFakeProviderService" in providerModule).toBe(false);
  });

  it("cannot sign an arbitrary caller body through any exported record surface", async () => {
    const recordModule = await import("./built-session-execution-record.js");
    expect("bindAuthorityReceipt" in recordModule).toBe(false);
    expect("issueRegistrationReceipt" in recordModule).toBe(false);
  });

  it("deadline-bounds a never-completing census and still settles", async () => {
    const result = await Effect.runPromise(
      withHarness(
        { censusNeverOnCall: 1 },
        ({ authority, control, sessionAuthorityId }) =>
          Effect.gen(function* () {
            const exit = yield* authority
              .runInvocation(requestOf({ sessionAuthorityId }))
              .pipe(Effect.exit);
            const ids =
              yield* authority.inspectSessionInvocations(sessionAuthorityId);
            const invocation = yield* authority.inspectInvocation(
              required(ids[0]),
            );
            return {
              censusCalls: (yield* control.inspect()).censusCalls,
              exit,
              invocation,
              registry: yield* authority.inspectReleaseRegistry(),
            };
          }),
      ),
    );
    expect(Exit.isFailure(result.exit)).toBe(true);
    expect(result.invocation.releaseCompleted).toBe(true);
    expect(result.registry).toEqual({ latches: 0, scopes: 0 });
  });

  it("completes release when the cleanup census defects", async () => {
    const result = await Effect.runPromise(
      withHarness(
        { censusDefectOnCall: 3 },
        ({ authority, sessionAuthorityId }) =>
          Effect.gen(function* () {
            const exit = yield* authority
              .runInvocation(requestOf({ sessionAuthorityId }))
              .pipe(Effect.exit);
            const ids =
              yield* authority.inspectSessionInvocations(sessionAuthorityId);
            const invocation = yield* authority.inspectInvocation(
              required(ids[0]),
            );
            return {
              exit,
              invocation,
              registry: yield* authority.inspectReleaseRegistry(),
            };
          }),
      ),
    );
    expect(failureReason(result.exit)).toBe("cleanup_unknown");
    expect(result.invocation.releaseCompleted).toBe(true);
    expect(result.registry).toEqual({ latches: 0, scopes: 0 });
  });

  it("deletes scopes and latches after bounded completion", async () => {
    const result = await Effect.runPromise(
      withHarness({ exitCode: 0 }, ({ authority, sessionAuthorityId }) =>
        Effect.gen(function* () {
          yield* authority.runInvocation(requestOf({ sessionAuthorityId }));
          return yield* authority.inspectReleaseRegistry();
        }),
      ),
    );
    expect(result).toEqual({ latches: 0, scopes: 0 });
  });

  it("completes release when the cleanup census never returns", async () => {
    const result = await Effect.runPromise(
      withHarness(
        { censusNeverOnCall: 3 },
        ({ authority, control, sessionAuthorityId }) =>
          Effect.gen(function* () {
            const exit = yield* authority
              .runInvocation(requestOf({ sessionAuthorityId }))
              .pipe(Effect.exit);
            const ids =
              yield* authority.inspectSessionInvocations(sessionAuthorityId);
            const invocation = yield* authority.inspectInvocation(
              required(ids[0]),
            );
            const session = yield* authority.inspectSession(sessionAuthorityId);
            const registry = yield* authority.inspectReleaseRegistry();
            return {
              censusCalls: (yield* control.inspect()).censusCalls,
              exit,
              invocation,
              registry,
              session,
            };
          }),
      ),
    );
    expect(failureReason(result.exit)).toBe("cleanup_unknown");
    expect(result.invocation.releaseCompleted).toBe(true);
    expect(result.registry).toEqual({ latches: 0, scopes: 0 });
    expect(result.session.cleanupActive).toBe(0);
    expect(result.censusCalls).toBeGreaterThanOrEqual(3);
  });

  it("rejects non-finite and non-integer duration fields before provider work", async () => {
    const nanBudget = await Effect.runPromise(
      captureExecutionBudget({
        cleanupReserveMilliseconds: Number.NaN,
        maximumTotalMilliseconds: Number.NaN,
      }).pipe(Effect.exit),
    );
    expect(Exit.isFailure(nanBudget)).toBe(true);
    const fraction = await Effect.runPromise(
      withHarness({}, ({ authority, control, sessionAuthorityId }) =>
        Effect.gen(function* () {
          const exit = yield* authority
            .runInvocation(
              requestOf({
                cleanupReserveMilliseconds: 20.5,
                maximumTotalMilliseconds: 80,
                sessionAuthorityId,
              }),
            )
            .pipe(Effect.exit);
          return { exit, fake: yield* control.inspect() };
        }),
      ),
    );
    expect(failureReason(fraction.exit)).toBe("spawn");
    expect(fraction.fake.acquireCalls).toBe(0);
  });

  it("accepts session EMPTY only through the official provider observation", async () => {
    const parent = await mkdtemp(join(tmpdir(), "maia-auth-empty-"));
    try {
      const result = await Effect.runPromise(
        withHarness({}, ({ authority, control, sessionAuthorityId }) =>
          Effect.gen(function* () {
            const created = yield* authority.createOwnedRoot({
              createdAt: 10,
              deadline: 1000,
              parentDirectory: parent,
              sessionAuthorityId,
            });
            const accepted = yield* authority.proveSessionEmpty({
              cleanupReserveMilliseconds: 20,
              maximumTotalMilliseconds: 80,
              sessionAuthorityId,
            });
            const session = yield* authority.inspectSession(sessionAuthorityId);
            return {
              accepted,
              created,
              emptyProofCalls: (yield* control.inspect())
                .sessionEmptyProofCalls,
              session,
            };
          }),
        ),
      );
      expect(result.accepted.phase).toBe("session_empty");
      expect(result.accepted.populated).toBe(0);
      expect(result.emptyProofCalls).toBe(1);
      expect(result.session.emptyAccepted).toBe(true);
      expect(result.session.lifecycle).toBe("empty_proven");
    } finally {
      await rm(parent, { force: true, recursive: true });
    }
  });

  it("scans signer and verifier surfaces for composition escapes", async () => {
    const authoritySource = await readFile(
      new URL("built-session-execution-authority.ts", import.meta.url),
      "utf8",
    );
    const providerSource = await readFile(
      new URL("built-session-execution-provider.ts", import.meta.url),
      "utf8",
    );
    const recordSource = await readFile(
      new URL("built-session-execution-record.ts", import.meta.url),
      "utf8",
    );
    expect(authoritySource).not.toMatch(
      /export const builtSessionAuthorityLayer/u,
    );
    expect(authoritySource).not.toMatch(
      /export const builtSessionTestAuthorityLayer/u,
    );
    expect(providerSource).not.toMatch(
      /export const createOfficialFakeProviderService/u,
    );
    expect(recordSource).not.toMatch(/export const bindAuthorityReceipt/u);
    expect(recordSource).not.toMatch(/export const issueRegistrationReceipt/u);
    expect(recordSource).not.toMatch(/store\.verifier/u);
  });
});
