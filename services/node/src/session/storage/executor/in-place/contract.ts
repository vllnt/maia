import type { DatabaseSync, SQLInputValue } from "node:sqlite";

import type * as p from "@maiaos/protocol";

import type * as pr from "../../projection/index.js";

export type Db = DatabaseSync;

export type Ex = NonNullable<p.Session["executor"]>;

export type Ef = NonNullable<Ex["effort"]>;

export type SS = pr.StoredSession;

export type InPlaceSwitchDeps = {
  readonly clearSessionUsageLimit: (db: Db, id: string) => void;
  readonly insertSessionExecutorBinding: (
    db: Db,
    input: {
      readonly executor: Ex;
      readonly recordedAt: string;
      readonly sessionId: string;
    },
  ) => void;
  readonly inTransaction: <T>(db: Db, fn: () => T) => T;
  readonly nextSession: (
    s: SS,
    input: { readonly recordedAt: string; readonly state: SS["state"] },
  ) => SS;
  /** Records the handoff the switch leaves pending, in the switch's transaction. */
  readonly notePendingHandoff: (
    db: Db,
    input: {
      readonly recordedAt: string;
      readonly sessionId: string;
      readonly switchedJson: string;
    },
  ) => void;
  readonly openQuestionSql: (column: string) => string;
  readonly pendingApprovalSql: (column: string) => string;
  readonly readSession: (db: Db, id: string) => SS;
  readonly refuseHeldSwitchFence: (db: Db, id: string) => void;
  readonly requireActiveCapacity: (db: Db) => void;
  readonly requireBindableConnection: (
    db: Db,
    input: {
      readonly connectionId: string;
      readonly effort?: Ef;
      readonly executor?: string;
      readonly model?: string;
    },
  ) => Ex;
  readonly requireExecutorCapacity: (
    db: Db,
    x: Pick<Ex, "connectionId" | "kind">,
    input: { readonly ignoreSessionId?: string; readonly recordedAt: string },
  ) => void;
  readonly requireHostAccount: (db: Db, x: Ex) => void;
  readonly requireNotArchived: (db: Db, id: string) => void;
  readonly requirePiProvider: (
    provider: InPlaceSwitchInput["provider"],
  ) => void;
  readonly requireWorkAdmission: (
    db: Db,
    input: { readonly connectionId: string; readonly projectId: string },
  ) => void;
  readonly selectExecutorConnection: (
    db: Db,
    input: {
      readonly kind: string;
      readonly projectId: string;
      readonly recordedAt: string;
      readonly systemDefault: boolean;
    },
  ) => Ex;
  readonly sessionRuntimeProfile: (s: SS) => {
    readonly profile: string;
    readonly runtime: string;
  };
  readonly updateSessionState: (db: Db, next: SS, at: string) => void;
  readonly withEffort: (x: Ex, effort: Ef | undefined) => Ex;
};

export type InPlaceSwitchInput = {
  readonly expectedRevision?: string;
  readonly isSourceCommand?: (text: string) => boolean;
  readonly isTargetCommand?: (text: string) => boolean;
  readonly provider?: {
    readonly model: string;
    readonly poolId: string;
    readonly providerId: string;
  };
  readonly sessionId: string;
  readonly target: {
    readonly connectionId?: string;
    readonly effort?: Ef;
    readonly kind: string;
    readonly model?: string;
  };
  readonly targetSupportsAttachments: boolean;
};

export type FenceInput = InPlaceSwitchInput & { readonly commandId: string };

export type CommitInput = FenceInput & {
  readonly actorId: string;
  readonly expectedRevision: string;
  readonly requestDigest: string;
  readonly stopRevision: string;
};

/** One switch's hold on a Session's fence: its command ID and the stop epoch it set. */
export type FenceTarget = {
  readonly commandId: string;
  readonly sessionId: string;
  readonly stopRevision: string;
};

export type ReplayInput = Pick<
  CommitInput,
  "actorId" | "commandId" | "requestDigest" | "sessionId"
>;

export type Context = {
  readonly at: string;
  readonly deps: InPlaceSwitchDeps;
};

/** A value a statement binds. */
export type SqlValue = SQLInputValue;
