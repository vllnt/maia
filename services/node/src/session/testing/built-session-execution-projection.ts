import { BuiltSessionAuthorityFailure } from "./built-session-execution-failure.js";
import type { BuiltSessionBoundHandle } from "./built-session-execution-handle.js";
import {
  describeBuiltSessionLifecycle,
  transitionBuiltSessionLifecycle,
} from "./built-session-execution-lifecycle.js";
import {
  BUILT_SESSION_AUTHORITY_PROVIDER_NAME,
  BUILT_SESSION_AUTHORITY_PROVIDER_VERSION,
  BUILT_SESSION_FAKE_PROVIDER_NAME,
  BUILT_SESSION_FAKE_PROVIDER_VERSION,
} from "./built-session-execution-policy.js";
import type {
  BoundaryController,
  FakeState,
  InvocationRecord,
  LifecycleSnapshot,
  SessionRecord,
} from "./built-session-execution-private-types.js";
import type { FakeProviderScript } from "./built-session-execution-provider.js";
import type { BuiltSessionRootCreationReceipt } from "./built-session-execution-receipt.js";
import {
  digestRootIdentity,
  digestUtf8,
  unboundRootIdentityDigest,
  unregisteredRegistrationDigest,
} from "./built-session-execution-receipt.js";
import type { BuiltSessionRootIdentity } from "./built-session-execution-record.js";
import {
  type BuiltSessionInvocationSnapshot,
  type BuiltSessionOwnedRootSnapshot,
  type BuiltSessionSessionSnapshot,
  freezeSnapshot,
  type OfficialFakeSnapshot,
} from "./built-session-execution-snapshot.js";

export const projectOfficialFakeSnapshot = (
  fake: FakeState,
): OfficialFakeSnapshot =>
  freezeSnapshot({
    acquireCalls: fake.acquireCalls,
    censusCalls: fake.censusCalls,
    closeCalls: fake.closeCalls,
    descendantPresent: fake.descendantPresent,
    empty: fake.empty,
    emptyProofCalls: fake.emptyProofCalls,
    eventWaiters: fake.eventWaiterCount,
    gateWaiters: fake.gateWaiterCount,
    helpersCreated: fake.helpersCreated,
    prepareCalls: fake.prepareCalls,
    prepared: fake.prepared,
    reclaimCalls: fake.reclaimCalls,
    reclaimedControllerIds: [...fake.reclaimedControllerIds],
    sessionEmptyProofCalls: fake.sessionEmptyProofCalls,
    startCalls: fake.startCalls,
    started: fake.started,
    targetsCreated: fake.targetsCreated,
    terminateCalls: fake.terminateCalls,
    terminated: fake.terminated,
    terminatedControllerIds: [...fake.terminatedControllerIds],
  });

export const projectFakeBoundaryHandle = (input: {
  readonly boundaryId: string;
  readonly controller: BoundaryController;
  readonly fake: FakeState;
  readonly openedAt: number;
}): BuiltSessionBoundHandle => ({
  ...input.controller,
  boundaryId: input.boundaryId,
  openedAt: input.openedAt,
  ownerKind: input.fake.script.handleOwnerKind ?? input.controller.ownerKind,
});

export const projectFakeCensus = (
  fake: FakeState,
  handle?: BuiltSessionBoundHandle,
) => {
  if (handle === undefined) {
    return {
      helpersCreated: fake.helpersCreated,
      targetsCreated: fake.targetsCreated,
    };
  }
  const state = fake.controllers.get(handle.controllerId);
  return {
    helpersCreated: state?.helpersCreated ?? 0,
    targetsCreated: state?.targetsCreated ?? 0,
  };
};

export const receiptOccurrence = (
  script: FakeProviderScript,
  now: number,
  deadline: number,
): number => (script.postDeadline === true ? deadline + 1 : now);

const receiptBase = (record: InvocationRecord, now: number) => ({
  artifactIdentity: record.program,
  authorityId: record.authorityId,
  boundaryId:
    record.handle?.boundaryId ?? record.boundaryId ?? "unpublished-boundary",
  deadline: record.budget.absoluteDeadline,
  invocationId: record.invocationId,
  now,
  providerName: record.providerName ?? BUILT_SESSION_FAKE_PROVIDER_NAME,
  providerVersion:
    record.providerVersion ?? BUILT_SESSION_FAKE_PROVIDER_VERSION,
  registrationDigest:
    record.registrationAttestation === undefined
      ? unregisteredRegistrationDigest
      : digestUtf8(record.registrationAttestation),
  requestDigest: record.requestDigest ?? digestUtf8("unbound-request"),
  rootIdentity:
    record.session.ownedRoot === undefined
      ? unboundRootIdentityDigest
      : digestRootIdentity(record.session.ownedRoot.identity),
  sessionAuthorityId: record.session.sessionAuthorityId,
  treeId: record.treeId,
});

export const projectReceiptIdentity = (
  record: InvocationRecord,
  now: number,
) => {
  const expected = receiptBase(record, now);
  const { now: _expectedAt, ...identity } = expected;
  return { expected, identity };
};

export const projectPreparedReceipt = (
  script: FakeProviderScript,
  record: InvocationRecord,
  now: number,
) => {
  const { expected, identity } = projectReceiptIdentity(record, now);
  return {
    ...identity,
    boundaryId:
      script.identityMismatch === true
        ? "forged-boundary"
        : expected.boundaryId,
    capability: "exact_empty_proof" as const,
    order: record.lastAcceptedOrder + 1,
    phase: "prepared" as const,
    preparedAt: receiptOccurrence(script, now, record.budget.absoluteDeadline),
    stopped: true as const,
  };
};

export const projectStartedReceipt = (
  script: FakeProviderScript,
  record: InvocationRecord,
  now: number,
) => {
  const { expected, identity } = projectReceiptIdentity(record, now);
  return {
    ...identity,
    boundaryId:
      script.identityMismatch === true
        ? "forged-boundary"
        : expected.boundaryId,
    order: record.lastAcceptedOrder + 1,
    phase: "started" as const,
    startedAt: receiptOccurrence(script, now, record.budget.absoluteDeadline),
  };
};

export const projectEmptyReceipt = (
  script: FakeProviderScript,
  record: InvocationRecord,
  now: number,
) => ({
  ...projectReceiptIdentity(record, now).identity,
  order: record.lastAcceptedOrder + 1,
  phase: "empty" as const,
  populated: script.populatedEmpty === true ? 1 : 0,
  provenAt: receiptOccurrence(script, now, record.budget.absoluteDeadline),
});

export const projectBoundaryController = (
  record: InvocationRecord,
  controllerId: string,
): BoundaryController => ({
  authorityId: record.authorityId,
  controllerId,
  deadline: record.budget.absoluteDeadline,
  invocationId: record.invocationId,
  ownerKind: record.ownerKind,
  providerName: BUILT_SESSION_FAKE_PROVIDER_NAME,
  providerVersion: BUILT_SESSION_FAKE_PROVIDER_VERSION,
  sessionAuthorityId: record.session.sessionAuthorityId,
  treeId: record.treeId,
});

export const boundaryHandleMismatch = (input: {
  readonly acquireEntry: number;
  readonly controller: BoundaryController;
  readonly handle: BuiltSessionBoundHandle;
  readonly now: number;
  readonly record: InvocationRecord;
}): boolean => {
  const { acquireEntry, controller, handle, now, record } = input;
  return (
    handle.authorityId !== record.authorityId ||
    handle.controllerId !== controller.controllerId ||
    handle.deadline !== record.budget.absoluteDeadline ||
    handle.invocationId !== record.invocationId ||
    handle.ownerKind !== record.ownerKind ||
    handle.providerName !== BUILT_SESSION_FAKE_PROVIDER_NAME ||
    handle.providerVersion !== BUILT_SESSION_FAKE_PROVIDER_VERSION ||
    handle.sessionAuthorityId !== record.session.sessionAuthorityId ||
    handle.treeId !== record.treeId ||
    handle.boundaryId.length === 0 ||
    handle.openedAt < acquireEntry ||
    handle.openedAt > now ||
    handle.openedAt > record.budget.absoluteDeadline
  );
};

export const copyBoundedExit = (
  maxOutputBytes: number,
  decoded: {
    readonly code: number;
    readonly stderr: {
      readonly bytes: readonly number[];
      readonly stored: number;
    };
    readonly stdout: {
      readonly bytes: readonly number[];
      readonly stored: number;
    };
  },
) => {
  const stdoutBytes = Uint8Array.from(decoded.stdout.bytes);
  const stderrBytes = Uint8Array.from(decoded.stderr.bytes);
  const valid =
    decoded.stdout.stored <= maxOutputBytes &&
    decoded.stderr.stored <= maxOutputBytes &&
    stdoutBytes.byteLength === decoded.stdout.stored &&
    stderrBytes.byteLength === decoded.stderr.stored;
  return valid ? { code: decoded.code, stderrBytes, stdoutBytes } : undefined;
};

export const projectSessionEmptyLifecycle = (
  snapshot: LifecycleSnapshot,
): BuiltSessionAuthorityFailure | LifecycleSnapshot =>
  (
    [
      { type: "validate" },
      { type: "acquire" },
      { type: "boundaryReady" },
      { type: "terminate" },
      { type: "waitEmpty" },
      { type: "emptyProven" },
    ] as const
  ).reduce<BuiltSessionAuthorityFailure | LifecycleSnapshot>(
    (current, event) => {
      if (current instanceof BuiltSessionAuthorityFailure) return current;
      const next = transitionBuiltSessionLifecycle(current, event);
      return (
        next ??
        new BuiltSessionAuthorityFailure({
          message: "Session EMPTY projected an illegal lifecycle event.",
          reason: "cleanup_unknown",
        })
      );
    },
    snapshot,
  );

export const projectSessionEmptyExpected = (input: {
  readonly absoluteDeadline: number;
  readonly now: number;
  readonly rootIdentity: string;
  readonly session: SessionRecord;
}) => ({
  artifactIdentity: "session-root",
  authorityId: input.session.sessionAuthorityId,
  boundaryId: input.session.treeId,
  deadline: input.absoluteDeadline,
  invocationId: input.session.sessionAuthorityId,
  now: input.now,
  providerName: BUILT_SESSION_FAKE_PROVIDER_NAME,
  providerVersion: BUILT_SESSION_FAKE_PROVIDER_VERSION,
  registrationDigest: digestUtf8(
    `session-empty:${input.session.sessionAuthorityId}:${input.session.treeId}`,
  ),
  requestDigest: digestUtf8(
    `session-empty-request:${input.session.sessionAuthorityId}`,
  ),
  rootIdentity: input.rootIdentity,
  sessionAuthorityId: input.session.sessionAuthorityId,
  treeId: input.session.treeId,
});

export const projectSessionSnapshot = (
  session: SessionRecord,
): BuiltSessionSessionSnapshot =>
  freezeSnapshot({
    admissionActive: session.admissionActive,
    cleanupActive: session.cleanupActive,
    deleting: false,
    emptyAccepted: session.emptyAccepted,
    emptyPopulated: session.emptyReceipt?.populated,
    lifecycle: describeBuiltSessionLifecycle(session.snapshot),
    rootPath: session.rootPath,
    sessionAuthorityId: session.sessionAuthorityId,
    treeId: session.treeId,
  });

export const projectInvocationSnapshot = (
  record: InvocationRecord,
): BuiltSessionInvocationSnapshot =>
  freezeSnapshot({
    boundaryId: record.boundaryId,
    directExitObserved: record.directExitObserved,
    handlePublished: record.handlePublished,
    helpersCreated: record.helpersCreated,
    invocationId: record.invocationId,
    lifecycle: describeBuiltSessionLifecycle(record.snapshot),
    ownerKind: record.ownerKind,
    providerName: record.providerName,
    providerVersion: record.providerVersion,
    registrationAttestation: record.registrationAttestation,
    releaseCompleted: record.releaseCompleted,
    releaseStarted: record.releaseStarted,
    requestDigest: record.requestDigest,
    sessionAuthorityId: record.session.sessionAuthorityId,
    startAcknowledged: record.startAcknowledged,
    startDispatched: record.startDispatched,
    stderr: record.stderr,
    stdout: record.stdout,
    targetsCreated: record.targetsCreated,
    treeId: record.treeId,
  });

export type OwnedRootProjectionInput = {
  readonly createdAt: number;
  readonly deadline: number;
  readonly parentDirectory: string;
  readonly sessionAuthorityId: string;
};

export const projectOwnedRootSnapshot = (input: {
  readonly identity: BuiltSessionRootIdentity;
  readonly receipt: BuiltSessionRootCreationReceipt;
  readonly rootPath: string;
}): BuiltSessionOwnedRootSnapshot =>
  freezeSnapshot({
    identity: { ...input.identity },
    receipt: { ...input.receipt },
    rootPath: input.rootPath,
  });

export const projectRootReceiptBody = (
  session: SessionRecord,
  input: OwnedRootProjectionInput,
  identity: BuiltSessionRootIdentity,
) => ({
  authorityId: session.sessionAuthorityId,
  canonicalPath: identity.canonicalPath,
  createdAt: input.createdAt,
  deadline: input.deadline,
  device: identity.device,
  inode: identity.inode,
  order: session.lastAcceptedOrder + 1,
  phase: "root_created" as const,
  providerName: BUILT_SESSION_AUTHORITY_PROVIDER_NAME,
  providerVersion: BUILT_SESSION_AUTHORITY_PROVIDER_VERSION,
  rootIdentity: digestRootIdentity(identity),
  sessionAuthorityId: session.sessionAuthorityId,
  treeId: session.treeId,
});
