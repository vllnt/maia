import type {
  Connection,
  SessionCreationItem,
  SessionCreationOutcome,
  SessionCreationRefusal,
  SessionCreationStage,
  VendorExecutorId,
} from "@maiaos/sdk";

export type ExecutorKind = VendorExecutorId;

/**
 * What a person asked for. `bulk` turns every non-empty line into one
 * Session whose first turn is that line; `single` makes one Session and
 * sends the whole text, if any, as its first turn.
 */
export type CreationDraft = {
  /**
   * A branch, tag or commit: each Session codes in its own worktree from
   * it. Without one, Sessions run in the execution Workspace itself.
   */
  readonly baseRef?: string;
  /** A named account or gateway; without it the Node picks an account. */
  readonly connectionId?: string;
  readonly executor: ExecutorKind;
  readonly mode: "bulk" | "single";
  /** A model the gateway serves; a vendor account refuses one. */
  readonly model?: string;
  readonly projectId: string;
  readonly text: string;
  /** A ready execution Workspace of the Project; the main checkout by default. */
  readonly workspaceId?: string;
};

/**
 * How the batch reaches the Node. Today every item becomes an executor
 * Session; the S19 Run ledger adds `"run-ledger"` here, with the same
 * preview, confirmation and per-item outcomes.
 */
export type CreationDispatch = "sessions";

/** One task of the batch, with the command IDs the SDK minted once. */
export type CreationItem = SessionCreationItem;

export type LineRefusal = SessionCreationRefusal;

export type CreationStage = SessionCreationStage;

/** One item's progress, as the SDK's batch reports it. */
export type CreationOutcome = SessionCreationOutcome;

export type ConnectionSummary = Pick<
  Connection,
  | "connectionId"
  | "executor"
  | "limitedUntil"
  | "maxConcurrentSessions"
  | "name"
  | "state"
>;

/**
 * The exact batch a person confirms. `digest` covers every target, task
 * and command ID, so a confirmation binds to this list and nothing else.
 */
export type CreationPreview = {
  readonly baseRef?: string;
  readonly connection?: ConnectionSummary;
  readonly digest: string;
  readonly dispatch: CreationDispatch;
  readonly executor: ExecutorKind;
  readonly expiresAt: number;
  readonly items: readonly CreationItem[];
  readonly model?: string;
  readonly previewId: string;
  readonly projectId: string;
  readonly refusals: readonly LineRefusal[];
  readonly warnings: readonly string[];
  readonly workspaceId: string;
  readonly workspaceName: string;
};
