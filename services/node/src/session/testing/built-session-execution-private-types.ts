import type { Deferred, Semaphore } from "effect";

import type { BuiltSessionExecutionBudget } from "./built-session-execution-budget.js";
import type {
  OfficialFakeEventName,
  OfficialFakeGateName,
} from "./built-session-execution-contract.js";
import type { BuiltSessionBoundHandle } from "./built-session-execution-handle.js";
import type { BuiltSessionLifecycleState } from "./built-session-execution-lifecycle.js";
import type { BuiltSessionOwnerKind } from "./built-session-execution-policy.js";
import type { FakeProviderScript } from "./built-session-execution-provider.js";
import type {
  BuiltSessionRootCreationReceipt,
  BuiltSessionSessionEmptyReceipt,
} from "./built-session-execution-receipt.js";
import type { BuiltSessionRootIdentity } from "./built-session-execution-record.js";

export type LifecycleSnapshot = BuiltSessionLifecycleState;
export type SessionRecord = {
  admissionActive: number;
  cleanupActive: number;
  deleting: false;
  emptyAccepted: boolean;
  emptyReceipt?: BuiltSessionSessionEmptyReceipt;
  readonly invocationIds: string[];
  lastAcceptedAt: number;
  lastAcceptedOrder: number;
  readonly mutex: Semaphore.Semaphore;
  ownedRoot?: {
    readonly identity: BuiltSessionRootIdentity;
    readonly receipt: BuiltSessionRootCreationReceipt;
  };
  rootPath?: string;
  readonly sessionAuthorityId: string;
  snapshot: LifecycleSnapshot;
  readonly treeId: string;
};
export type BoundaryController = {
  readonly authorityId: string;
  readonly controllerId: string;
  readonly deadline: number;
  readonly invocationId: string;
  readonly ownerKind: BuiltSessionOwnerKind;
  readonly providerName: string;
  readonly providerVersion: string;
  readonly sessionAuthorityId: string;
  readonly treeId: string;
};
export type InvocationRecord = {
  readonly authorityId: string;
  boundaryId?: string;
  budget: BuiltSessionExecutionBudget;
  cleanupCause?: unknown;
  cleanupCounted: boolean;
  controller?: BoundaryController;
  directExitObserved: boolean;
  handle?: BuiltSessionBoundHandle;
  handlePublished: boolean;
  helpersCreated: number;
  readonly invocationId: string;
  lastAcceptedAt: number;
  lastAcceptedOrder: number;
  readonly maxOutputBytes: number;
  readonly ownerKind: BuiltSessionOwnerKind;
  readonly program: string;
  providerName?: string;
  providerVersion?: string;
  registrationAttestation?: string;
  releaseCompleted: boolean;
  releaseStarted: boolean;
  requestDigest?: string;
  readonly rootPath?: string;
  readonly session: SessionRecord;
  snapshot: LifecycleSnapshot;
  startAcknowledged: boolean;
  startDispatched: boolean;
  stderr: string;
  stdout: string;
  targetsCreated: number;
  readonly treeId: string;
};
export type ControllerState = {
  boundaryId?: string;
  helpersCreated: number;
  published: boolean;
  reclaimed: boolean;
  targetsCreated: number;
  terminated: boolean;
};
export type EventState = {
  pending: number;
  readonly waiters: Deferred.Deferred<true>[];
};
export type GateState = {
  held: boolean;
  permits: number;
  readonly waiters: Deferred.Deferred<true>[];
};
export type FakeState = {
  acquireCalls: number;
  censusCalls: number;
  closeCalls: number;
  readonly controllers: Map<string, ControllerState>;
  descendantPresent: boolean;
  empty: boolean;
  emptyProofCalls: number;
  readonly events: Record<OfficialFakeEventName, EventState>;
  eventWaiterCount: number;
  readonly gates: Record<OfficialFakeGateName, GateState>;
  gateWaiterCount: number;
  helpersCreated: number;
  readonly mutex: Semaphore.Semaphore;
  prepareCalls: number;
  prepared: boolean;
  reclaimCalls: number;
  readonly reclaimedControllerIds: string[];
  retainedWaiterCount: number;
  readonly script: FakeProviderScript;
  sessionEmptyProofCalls: number;
  startCalls: number;
  started: boolean;
  targetsCreated: number;
  terminateCalls: number;
  terminated: boolean;
  readonly terminatedControllerIds: string[];
};
export type ReleaseRegistry = {
  readonly latches: Map<string, Deferred.Deferred<true>>;
  readonly mutex: Semaphore.Semaphore;
  readonly scopes: Set<string>;
};
export type AuthorityState = {
  readonly admission: Semaphore.Semaphore;
  readonly authoritySecret: Buffer;
  readonly boundaryIds: Set<string>;
  readonly boundaryMutex: Semaphore.Semaphore;
  readonly cleanupAdmission: Semaphore.Semaphore;
  readonly fake?: FakeState;
  readonly helperSecret?: Buffer;
  readonly records: Map<string, InvocationRecord>;
  readonly registry: ReleaseRegistry;
  readonly sessions: Map<string, SessionRecord>;
  readonly storeMutex: Semaphore.Semaphore;
};
