import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Cause, Effect, Exit, Fiber, Option } from "effect";
import { describe, expect, it } from "vitest";

import {
  BuiltSessionExecutionAuthority,
  openBuiltSessionTestHarness,
} from "./built-session-execution-authority.js";
import {
  acceptLifecycleReceipt,
  decodePreparedReceipt,
  digestInvocationRequest,
  digestUtf8,
} from "./built-session-execution-receipt.js";

const attest = (unsigned: Record<string, unknown>) => ({
  ...unsigned,
  attestation: "a".repeat(64),
});

const structuralVerifier = { verify: () => true } as const;

const required = <TValue>(value: TValue | undefined): TValue => {
  if (value === undefined) throw new Error("Expected a defined test value.");
  return value;
};

describe("built-session session empty receipt and root ownership", () => {
  it("refuses deletion when children are clean but the session has no EMPTY subtree receipt", async () => {
    const parent = await mkdtemp(join(tmpdir(), "maia-auth-parent-"));
    try {
      const result = await Effect.runPromise(
        Effect.gen(function* () {
          const harness = yield* openBuiltSessionTestHarness({});
          return yield* Effect.gen(function* () {
            const authority = yield* BuiltSessionExecutionAuthority;
            const { sessionAuthorityId } = yield* authority.createSession({});
            const created = yield* authority.createOwnedRoot({
              createdAt: 10,
              deadline: 1000,
              parentDirectory: parent,
              sessionAuthorityId,
            });
            const before = yield* authority.inspectRootEligibility(
              created.rootPath,
            );
            const accepted = yield* authority.proveSessionEmpty({
              cleanupReserveMilliseconds: 20,
              maximumTotalMilliseconds: 80,
              sessionAuthorityId,
            });
            const after = yield* authority.inspectRootEligibility(
              created.rootPath,
            );
            return { accepted, after, before };
          }).pipe(Effect.provide(harness.layer));
        }),
      );
      expect(result.before).toBe(false);
      expect(result.accepted.populated).toBe(0);
      expect(result.after).toBe(true);
    } finally {
      await rm(parent, { force: true, recursive: true });
    }
  });

  it("does not grant deletion ownership when establishSessionAuthority observes a caller path", async () => {
    const root = await mkdtemp(join(tmpdir(), "maia-auth-caller-"));
    try {
      const result = await Effect.runPromise(
        Effect.gen(function* () {
          const harness = yield* openBuiltSessionTestHarness({});
          return yield* Effect.gen(function* () {
            const authority = yield* BuiltSessionExecutionAuthority;
            const { sessionAuthorityId } = yield* authority.createSession({
              rootPath: root,
            });
            const session = yield* authority.inspectSession(sessionAuthorityId);
            const eligible = yield* authority.inspectRootEligibility(root);
            return { eligible, session };
          }).pipe(Effect.provide(harness.layer));
        }),
      );
      expect(result.session.emptyAccepted).toBe(false);
      expect(result.eligible).toBe(false);
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  });

  it("refuses deletion while a sibling record sharing the root is not clean", async () => {
    const parent = await mkdtemp(join(tmpdir(), "maia-auth-sibling-"));
    try {
      const result = await Effect.runPromise(
        Effect.gen(function* () {
          const harness = yield* openBuiltSessionTestHarness({
            heldGates: ["exit"],
          });
          return yield* Effect.gen(function* () {
            const authority = yield* BuiltSessionExecutionAuthority;
            const { sessionAuthorityId } = yield* authority.createSession({});
            const created = yield* authority.createOwnedRoot({
              createdAt: 10,
              deadline: 1000,
              parentDirectory: parent,
              sessionAuthorityId,
            });
            const fiber = yield* authority
              .runInvocation({
                allowTestProvider: true,
                cleanupReserveMilliseconds: 20,
                cliArguments: ["--json"],
                environment: {},
                maximumTotalMilliseconds: 80,
                maxOutputBytes: 1024,
                ownerKind: "built-session-cli",
                program: "/fake/maia",
                rootPath: created.rootPath,
                sessionAuthorityId,
              })
              .pipe(Effect.forkChild);
            yield* harness.control.awaitEvent("startedAndWaitingForExit");
            const dirty =
              yield* authority.inspectSessionInvocations(sessionAuthorityId);
            const dirtyRecord = yield* authority.inspectInvocation(
              required(dirty[0]),
            );
            const eligible = yield* authority.inspectRootEligibility(
              created.rootPath,
            );
            yield* harness.control.releaseGate("exit");
            yield* Fiber.await(fiber);
            yield* authority.proveSessionEmpty({
              cleanupReserveMilliseconds: 20,
              maximumTotalMilliseconds: 80,
              sessionAuthorityId,
            });
            const eligibleAfterSiblingClean =
              yield* authority.inspectRootEligibility(created.rootPath);
            return { dirtyRecord, eligible, eligibleAfterSiblingClean };
          }).pipe(Effect.provide(harness.layer));
        }),
      );
      expect(result.dirtyRecord.helpersCreated).toBe(1);
      expect(result.dirtyRecord.targetsCreated).toBe(1);
      expect(result.eligible).toBe(false);
      expect(result.eligibleAfterSiblingClean).toBe(true);
    } finally {
      await rm(parent, { force: true, recursive: true });
    }
  });

  it("refuses deletion when the owned root is absent or replaced", async () => {
    const parent = await mkdtemp(join(tmpdir(), "maia-auth-replaced-"));
    try {
      const result = await Effect.runPromise(
        Effect.gen(function* () {
          const harness = yield* openBuiltSessionTestHarness({});
          return yield* Effect.gen(function* () {
            const authority = yield* BuiltSessionExecutionAuthority;
            const { sessionAuthorityId } = yield* authority.createSession({});
            const created = yield* authority.createOwnedRoot({
              createdAt: 10,
              deadline: 1000,
              parentDirectory: parent,
              sessionAuthorityId,
            });
            yield* Effect.promise(() =>
              rm(created.rootPath, { force: true, recursive: true }),
            );
            const absent = yield* authority.inspectRootEligibility(
              created.rootPath,
            );
            yield* Effect.promise(async () => {
              const { mkdir } = await import("node:fs/promises");
              await mkdir(created.rootPath, { mode: 0o700 });
            });
            const replaced = yield* authority.inspectRootEligibility(
              created.rootPath,
            );
            return { absent, replaced };
          }).pipe(Effect.provide(harness.layer));
        }),
      );
      expect(result.absent).toBe(false);
      expect(result.replaced).toBe(false);
    } finally {
      await rm(parent, { force: true, recursive: true });
    }
  });

  it("removes a partial owned root when creation validation fails", async () => {
    const parent = await mkdtemp(join(tmpdir(), "maia-auth-partial-"));
    try {
      const result = await Effect.runPromise(
        Effect.gen(function* () {
          const harness = yield* openBuiltSessionTestHarness({});
          return yield* Effect.gen(function* () {
            const authority = yield* BuiltSessionExecutionAuthority;
            const { sessionAuthorityId } = yield* authority.createSession({});
            yield* authority.createOwnedRoot({
              createdAt: 10,
              deadline: 1000,
              parentDirectory: parent,
              sessionAuthorityId,
            });
            const namesBefore = yield* Effect.promise(() => readdir(parent));
            const failed = yield* authority
              .createOwnedRoot({
                createdAt: 5,
                deadline: 1000,
                parentDirectory: parent,
                sessionAuthorityId,
              })
              .pipe(Effect.exit);
            const namesAfter = yield* Effect.promise(() => readdir(parent));
            return { failed, namesAfter, namesBefore };
          }).pipe(Effect.provide(harness.layer));
        }),
      );
      expect(Exit.isFailure(result.failed)).toBe(true);
      expect(result.namesAfter).toEqual(result.namesBefore);
    } finally {
      await rm(parent, { force: true, recursive: true });
    }
  });

  it("does not mutate or forget an owned root on deletion", async () => {
    const parent = await mkdtemp(join(tmpdir(), "maia-auth-nomutate-"));
    try {
      const result = await Effect.runPromise(
        Effect.gen(function* () {
          const harness = yield* openBuiltSessionTestHarness({});
          return yield* Effect.gen(function* () {
            const authority = yield* BuiltSessionExecutionAuthority;
            const { sessionAuthorityId } = yield* authority.createSession({});
            const created = yield* authority.createOwnedRoot({
              createdAt: 10,
              deadline: 1000,
              parentDirectory: parent,
              sessionAuthorityId,
            });
            const namesBefore = yield* Effect.promise(() => readdir(parent));
            const removed = yield* authority
              .removeOwnedRoot({ rootPath: created.rootPath })
              .pipe(Effect.exit);
            const namesAfter = yield* Effect.promise(() => readdir(parent));
            const session = yield* authority.inspectSession(sessionAuthorityId);
            return { created, namesAfter, namesBefore, removed, session };
          }).pipe(Effect.provide(harness.layer));
        }),
      );
      expect(Exit.isFailure(result.removed)).toBe(true);
      const failed = Exit.isFailure(result.removed)
        ? Option.getOrUndefined(Cause.findErrorOption(result.removed.cause))
        : undefined;
      expect(failed?.reason).toBe("platform_unsupported");
      expect(result.namesAfter).toEqual(result.namesBefore);
      expect(result.session.sessionAuthorityId).toBeTruthy();
    } finally {
      await rm(parent, { force: true, recursive: true });
    }
  });
});

describe("built-session receipt timestamp monotonicity", () => {
  it("rejects a later-order receipt whose phase timestamp moved backward", async () => {
    const requestDigest = digestInvocationRequest({
      cleanupReserveMilliseconds: 20,
      cliArguments: ["--json"],
      environment: {},
      maximumTotalMilliseconds: 80,
      maxOutputBytes: 64,
      ownerKind: "built-session-cli",
      program: "/fake/maia",
    });
    const expected = {
      artifactIdentity: "/fake/maia",
      authorityId: "invocation_a",
      boundaryId: "boundary_1",
      deadline: 1000,
      invocationId: "invocation_a",
      now: 50,
      providerName: "fake-test-boundary",
      providerVersion: "test-v1",
      registrationDigest: digestUtf8("reg"),
      requestDigest,
      rootIdentity: digestUtf8("unbound"),
      sessionAuthorityId: "session_a",
      treeId: "tree_a",
    };
    const preparedBody = {
      artifactIdentity: expected.artifactIdentity,
      authorityId: expected.authorityId,
      boundaryId: expected.boundaryId,
      capability: "exact_empty_proof" as const,
      deadline: expected.deadline,
      invocationId: expected.invocationId,
      order: 1,
      phase: "prepared" as const,
      providerName: expected.providerName,
      providerVersion: expected.providerVersion,
      registrationDigest: expected.registrationDigest,
      requestDigest: expected.requestDigest,
      rootIdentity: expected.rootIdentity,
      sessionAuthorityId: expected.sessionAuthorityId,
      stopped: true as const,
      treeId: expected.treeId,
    };
    const later = await Effect.runPromise(
      acceptLifecycleReceipt({
        decode: decodePreparedReceipt,
        expected,
        lastAcceptedAt: 40,
        lastAcceptedOrder: 0,
        receipt: attest({ ...preparedBody, preparedAt: 30 }),
        verifier: structuralVerifier,
      }).pipe(Effect.exit),
    );
    expect(Exit.isFailure(later)).toBe(true);
    const failed = Exit.isFailure(later)
      ? Option.getOrUndefined(Cause.findErrorOption(later.cause))
      : undefined;
    expect(failed?.message).toBe(
      "The lifecycle receipt timestamp moved backward.",
    );
    const accepted = await Effect.runPromise(
      acceptLifecycleReceipt({
        decode: decodePreparedReceipt,
        expected,
        lastAcceptedAt: 20,
        lastAcceptedOrder: 0,
        receipt: attest({ ...preparedBody, preparedAt: 20 }),
        verifier: structuralVerifier,
      }),
    );
    expect(accepted.order).toBe(1);
    expect(accepted.preparedAt).toBe(20);
  });

  it("rejects a replayed or skipped-order prepared receipt", async () => {
    const requestDigest = digestInvocationRequest({
      cleanupReserveMilliseconds: 20,
      cliArguments: ["--json"],
      environment: {},
      maximumTotalMilliseconds: 80,
      maxOutputBytes: 64,
      ownerKind: "built-session-cli",
      program: "/fake/maia",
    });
    const expected = {
      artifactIdentity: "/fake/maia",
      authorityId: "invocation_a",
      boundaryId: "boundary_1",
      deadline: 1000,
      invocationId: "invocation_a",
      now: 50,
      providerName: "fake-test-boundary",
      providerVersion: "test-v1",
      registrationDigest: digestUtf8("reg"),
      requestDigest,
      rootIdentity: digestUtf8("unbound"),
      sessionAuthorityId: "session_a",
      treeId: "tree_a",
    };
    const body = {
      artifactIdentity: expected.artifactIdentity,
      authorityId: expected.authorityId,
      boundaryId: expected.boundaryId,
      capability: "exact_empty_proof" as const,
      deadline: expected.deadline,
      invocationId: expected.invocationId,
      phase: "prepared" as const,
      preparedAt: 40,
      providerName: expected.providerName,
      providerVersion: expected.providerVersion,
      registrationDigest: expected.registrationDigest,
      requestDigest: expected.requestDigest,
      rootIdentity: expected.rootIdentity,
      sessionAuthorityId: expected.sessionAuthorityId,
      stopped: true as const,
      treeId: expected.treeId,
    };
    const replayed = await Effect.runPromise(
      acceptLifecycleReceipt({
        decode: decodePreparedReceipt,
        expected,
        lastAcceptedAt: 40,
        lastAcceptedOrder: 1,
        receipt: attest({ ...body, order: 1 }),
        verifier: structuralVerifier,
      }).pipe(Effect.exit),
    );
    expect(Exit.isFailure(replayed)).toBe(true);
    const replayedError = Exit.isFailure(replayed)
      ? Option.getOrUndefined(Cause.findErrorOption(replayed.cause))
      : undefined;
    expect(replayedError?.message).toBe(
      "The lifecycle receipt was replayed or stale.",
    );
    const skipped = await Effect.runPromise(
      acceptLifecycleReceipt({
        decode: decodePreparedReceipt,
        expected,
        lastAcceptedAt: 20,
        lastAcceptedOrder: 0,
        receipt: attest({ ...body, order: 2 }),
        verifier: structuralVerifier,
      }).pipe(Effect.exit),
    );
    expect(Exit.isFailure(skipped)).toBe(true);
    const skippedError = Exit.isFailure(skipped)
      ? Option.getOrUndefined(Cause.findErrorOption(skipped.cause))
      : undefined;
    expect(skippedError?.message).toBe(
      "The lifecycle receipt arrived in the wrong order.",
    );
  });
});

describe("built-session record trust surfaces", () => {
  it("does not export a signing oracle or session-EMPTY mutation", async () => {
    const recordModule = await import("./built-session-execution-record.js");
    expect("bindAuthorityReceipt" in recordModule).toBe(false);
    expect("issueRegistrationReceipt" in recordModule).toBe(false);
    expect("acceptSessionEmptyProof" in recordModule).toBe(false);
    expect("commitAcceptedSessionEmpty" in recordModule).toBe(false);
    expect("settleSessionSubtreeEmpty" in recordModule).toBe(false);
  });
});
