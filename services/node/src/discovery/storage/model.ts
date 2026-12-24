import type { VendorExecutorId } from "@maiaos/protocol";
import type { Effect } from "effect";

import type { NodeRuntimeError } from "../../runtime/errors/index.js";
import type { AdoptSessionInput } from "../../session/storage/index.js";
import type { PersistedCommandResult } from "../../storage/journal/index.js";
import type { ClaimDatabaseOperations } from "../claim/index.js";

/** What Maia itself knows: its own native IDs, adoptions and Projects. */
export type MaiaKnowledge = {
  readonly adoptions: ReadonlyMap<string, string>;
  readonly maiaNativeKeys: ReadonlySet<string>;
  readonly projectsByCommonDirectory: ReadonlyMap<string, string>;
};

/** One native session's identity across stores: (executor, native ID). */
export const nativeKey = (
  executor: VendorExecutorId,
  nativeId: string,
): string => `${executor}\u0000${nativeId}`;

export type PreviewKind = "adopt";

/** One preview to keep until its confirmation or expiry. */
export type PreviewInput = {
  readonly actorId: string;
  readonly commandId: string;
  readonly expiresAt: string;
  readonly kind: PreviewKind;
  readonly previewId: string;
  readonly previewJson: string;
};

export type StoredPreview = {
  readonly actorId: string;
  readonly commandId: string;
  readonly expiresAt: string;
  /** The digest of the preview's current ID, which a replay compares and sets. */
  readonly previewDigest: string;
  readonly previewJson: string;
  readonly state: "confirmed" | "open";
};

/** An adoption target as stored: the Project name instead of the title rule. */
export type AdoptionTargetRow = Omit<AdoptionTarget, "managerTitle"> & {
  readonly projectName: string;
};

export type AdoptionTarget = {
  readonly checkoutPath: string;
  readonly gitCommonDirectory: string;
  /** The title a manager Session takes for an owner when its caller names none. */
  readonly managerTitle: (owner: string) => string;
  readonly projectId: string;
  readonly workspaceId: string;
};

/**
 * Where a Session's account keeps its native transcripts: the user's own
 * folder, the Maia-managed folder of that account, or, for a gateway
 * account, a folder each Session has to itself.
 */
export type SessionAccount =
  | { readonly kind: "gateway" }
  | { readonly kind: "maia-managed"; readonly path: string }
  | { readonly kind: "system-default" };

/** The native session behind an executor Session, and the account it runs on. */
export type SessionNativeIdentity = {
  readonly account: SessionAccount;
  /** The Session's harness: a vendor CLI, or another harness a gateway account serves. */
  readonly executor: string;
  readonly nativeId?: string;
};

/** One turn of a Session, with the executor's own ID of it when the executor named one. */
export type SessionTurnKey = {
  /** The scheduler dispatched the turn, and the Node holds no ID of it from the executor yet. */
  readonly dispatching?: true;
  /** The source of the handoff the turn may carry: the Session's `fork-of` on its first message. */
  readonly handoffFrom?: string;
  readonly nativeTurnId?: string;
  readonly turnId: string;
};

export type SystemDefaultConnection = {
  readonly connectionId: string;
  readonly enabled: boolean;
};

export type DiscoveryDatabaseOperations = ClaimDatabaseOperations & {
  readonly confirmAdoption: (
    input: Omit<AdoptSessionInput, "consume"> & { readonly previewId: string },
  ) => Effect.Effect<PersistedCommandResult, NodeRuntimeError>;
  readonly findDiscoveryCommand: (input: {
    readonly actorId: string;
    readonly commandId: string;
    readonly method: string;
    readonly requestDigest: string;
  }) => Effect.Effect<PersistedCommandResult | undefined, NodeRuntimeError>;
  readonly readAdoptionTarget: (
    workspaceId: string,
  ) => Effect.Effect<AdoptionTarget | undefined, NodeRuntimeError>;
  readonly readAdoptionWorkspacesAt: (
    checkoutPath: string,
  ) => Effect.Effect<readonly string[], NodeRuntimeError>;
  readonly readDiscoveryKnowledge: Effect.Effect<
    MaiaKnowledge,
    NodeRuntimeError
  >;
  readonly readDiscoveryPreview: (
    kind: PreviewKind,
    previewId: string,
  ) => Effect.Effect<StoredPreview | undefined, NodeRuntimeError>;
  readonly readDiscoveryPreviewByCommand: (
    kind: PreviewKind,
    commandId: string,
  ) => Effect.Effect<StoredPreview | undefined, NodeRuntimeError>;
  readonly readSessionAdoption: (sessionId: string) => Effect.Effect<
    | undefined
    | {
        readonly executor: VendorExecutorId;
        readonly hostAuthority: boolean;
        readonly nativeId: string;
      },
    NodeRuntimeError
  >;
  readonly readSessionNativeIdentity: (
    sessionId: string,
  ) => Effect.Effect<SessionNativeIdentity | undefined, NodeRuntimeError>;
  /** Each turn of the Session, oldest first, with the executor's own ID of it when it named one. */
  readonly readSessionTurnKeys: (
    sessionId: string,
  ) => Effect.Effect<readonly SessionTurnKey[], NodeRuntimeError>;
  readonly readSystemDefaultConnection: (
    executor: VendorExecutorId,
  ) => Effect.Effect<SystemDefaultConnection | undefined, NodeRuntimeError>;
  readonly reissueDiscoveryPreview: (
    input: Omit<PreviewInput, "expiresAt" | "previewJson"> & {
      /** The digest the replay read; another replay that moved it first wins. */
      readonly replacedDigest: string;
    },
  ) => Effect.Effect<void, NodeRuntimeError>;
  /** Refuses, as an adopted Session's admission does, a held Project or Connection and a Connection no grant offers the Project. */
  readonly requireAdoptionAdmission: (input: {
    readonly connectionId: string;
    readonly projectId: string;
  }) => Effect.Effect<void, NodeRuntimeError>;
  readonly storeDiscoveryPreview: (
    input: PreviewInput,
  ) => Effect.Effect<void, NodeRuntimeError>;
};
