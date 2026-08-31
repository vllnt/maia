import type { BuiltSessionLifecycleState } from "./built-session-execution-lifecycle.js";
import type { BuiltSessionOwnerKind } from "./built-session-execution-policy.js";
import type {
  BuiltSessionRootCreationReceipt,
  BuiltSessionSessionEmptyReceipt,
} from "./built-session-execution-receipt.js";
import { copyBoundedPlainData } from "./built-session-structural-gate.js";

export type BuiltSessionRootIdentitySnapshot = {
  readonly canonicalPath: string;
  readonly device: number;
  readonly inode: number;
  readonly ownedByThisAuthority: boolean;
  readonly symbolicLink: boolean;
};

export const deepFreezeCopy = (value: unknown): unknown =>
  copyBoundedPlainData(value);

export const freezeSnapshot = <TValue>(value: TValue): TValue =>
  copyBoundedPlainData(value);

export type BuiltSessionSessionSnapshot = {
  readonly admissionActive: number;
  readonly cleanupActive: number;
  readonly deleting: boolean;
  readonly emptyAccepted: boolean;
  readonly emptyPopulated?: number;
  readonly lifecycle: BuiltSessionLifecycleState;
  readonly rootPath?: string;
  readonly sessionAuthorityId: string;
  readonly treeId: string;
};

export type BuiltSessionInvocationSnapshot = {
  readonly boundaryId?: string;
  readonly directExitObserved: boolean;
  readonly handlePublished: boolean;
  readonly helpersCreated: number;
  readonly invocationId: string;
  readonly lifecycle: BuiltSessionLifecycleState;
  readonly ownerKind: BuiltSessionOwnerKind;
  readonly providerName?: string;
  readonly providerVersion?: string;
  readonly registrationAttestation?: string;
  readonly releaseCompleted: boolean;
  readonly releaseStarted: boolean;
  readonly requestDigest?: string;
  readonly sessionAuthorityId: string;
  readonly startAcknowledged: boolean;
  readonly startDispatched: boolean;
  readonly stderr: string;
  readonly stdout: string;
  readonly targetsCreated: number;
  readonly treeId: string;
};

export type BuiltSessionReleaseRegistrySnapshot = {
  readonly latches: number;
  readonly scopes: number;
};

export type BuiltSessionOwnedRootSnapshot = {
  readonly identity: BuiltSessionRootIdentitySnapshot;
  readonly receipt: BuiltSessionRootCreationReceipt;
  readonly rootPath: string;
};

export type BuiltSessionNumericResult = {
  readonly code: number;
  readonly stderr: string;
  readonly stdout: string;
};

export type OfficialFakeSnapshot = {
  readonly acquireCalls: number;
  readonly censusCalls: number;
  readonly closeCalls: number;
  readonly descendantPresent: boolean;
  readonly empty: boolean;
  readonly emptyProofCalls: number;
  readonly eventWaiters: number;
  readonly gateWaiters: number;
  readonly helpersCreated: number;
  readonly prepareCalls: number;
  readonly prepared: boolean;
  readonly reclaimCalls: number;
  readonly reclaimedControllerIds: readonly string[];
  readonly sessionEmptyProofCalls: number;
  readonly startCalls: number;
  readonly started: boolean;
  readonly targetsCreated: number;
  readonly terminateCalls: number;
  readonly terminated: boolean;
  readonly terminatedControllerIds: readonly string[];
};

export const freezeSessionEmptyReceipt = (
  receipt: BuiltSessionSessionEmptyReceipt,
): BuiltSessionSessionEmptyReceipt => freezeSnapshot(receipt);
