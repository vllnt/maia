import type { DatabaseSync } from "node:sqlite";

import {
  type SessionSetupConfirmResult,
  sessionSetupConfirmResultSchema,
} from "@maiaos/protocol";
import { Schema } from "effect";

import { commandReceiptFromPersisted } from "../../../command-receipt/storage/index.js";
import {
  makeNodeRuntimeError,
  NodeRuntimeError,
} from "../../../runtime/errors/index.js";
import {
  commitCommandWithMutation,
  findPersistedCommand,
  getAggregateRevision,
  type PersistedCommandResult,
} from "../../../storage/journal/index.js";

const METHOD = "session.setup.confirm";
/** The approval counts its own revisions; the Session's revision does not move. */
const AGGREGATE_TYPE = "session-worktree-setup";
/** The receipt names the Session whose Project script a person confirmed. */
const TARGET_TYPE = "session";

/** Who confirmed which script digest for which Session's Project, under which command. */
export type SetupApprovalInput = {
  readonly actorId: string;
  readonly commandId: string;
  /** The digest the Project had confirmed at the preview, none before any; the confirmation replaces that digest. */
  readonly previousDigest?: string;
  readonly requestDigest: string;
  readonly sessionId: string;
  readonly setupDigest: string;
  readonly sourceWorkspaceId: string;
};

const approvalRow = Schema.Struct({ setupDigest: Schema.String });
const persistedApproval = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      sessionId: Schema.String,
      setupDigest: Schema.String,
    }),
  ),
);

/** The script digest a person confirmed for the Project's canonical Workspace, none before any. */
export const readSetupApproval = (
  database: DatabaseSync,
  sourceWorkspaceId: string,
): string | undefined => {
  const row = database
    .prepare(
      `SELECT setup_digest AS setupDigest
       FROM session_worktree_setup_approvals WHERE source_workspace_id = ?`,
    )
    .get(sourceWorkspaceId);
  return row === undefined
    ? undefined
    : Schema.decodeUnknownSync(approvalRow)(row).setupDigest;
};

/**
 * The confirmed digest a Session's Project scripts held when its setup ran,
 * none before the setup process started.
 */
export const readSetupRunDigest = (
  database: DatabaseSync,
  sessionId: string,
): string | undefined => {
  const row = database
    .prepare(
      `SELECT setup_digest AS setupDigest
       FROM session_worktrees WHERE session_id = ? AND setup_digest IS NOT NULL`,
    )
    .get(sessionId);
  return row === undefined
    ? undefined
    : Schema.decodeUnknownSync(approvalRow)(row).setupDigest;
};

/** Decodes a stored or replayed approval with its receipt. */
const approvalFromCommand = (
  commandId: string,
  persisted: PersistedCommandResult,
): SessionSetupConfirmResult => {
  try {
    const { sessionId, setupDigest } = persistedApproval(persisted.resultJson);
    return sessionSetupConfirmResultSchema.parse({
      delivery: persisted.duplicate ? "duplicate" : "new",
      method: METHOD,
      receipt: commandReceiptFromPersisted(commandId, persisted),
      sessionId,
      setupDigest,
    });
  } catch (error) {
    if (error instanceof NodeRuntimeError) throw error;
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The persisted setup approval is invalid.",
    );
  }
};

/** The approval a command already recorded, so a retry replays it after its preview expired. */
export const replaySetupApproval = (
  database: DatabaseSync,
  input: Pick<SetupApprovalInput, "actorId" | "commandId" | "requestDigest">,
): SessionSetupConfirmResult | undefined => {
  const persisted = findPersistedCommand(database, {
    ...input,
    method: METHOD,
  });
  return persisted === undefined
    ? undefined
    : approvalFromCommand(input.commandId, persisted);
};

/** A confirmation replaces the approval its preview saw; another Session's confirmation after the preview refuses it. */
const requireUnchanged = (
  database: DatabaseSync,
  input: SetupApprovalInput,
): void => {
  if (
    readSetupApproval(database, input.sourceWorkspaceId) !==
    input.previousDigest
  )
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The Project's setup approval changed since the preview: preview the script again.",
      true,
    );
};

const upsertApproval = (
  database: DatabaseSync,
  input: SetupApprovalInput,
  recordedAt: string,
): void => {
  database
    .prepare(
      `INSERT INTO session_worktree_setup_approvals(
         source_workspace_id, setup_digest, approved_by, command_id, approved_at
       ) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(source_workspace_id) DO UPDATE SET
         setup_digest = excluded.setup_digest,
         approved_by = excluded.approved_by,
         command_id = excluded.command_id,
         approved_at = excluded.approved_at`,
    )
    .run(
      input.sourceWorkspaceId,
      input.setupDigest,
      input.actorId,
      input.commandId,
      recordedAt,
    );
};

/** The command a confirmation commits: its receipt target, event and replayable result. */
const approvalCommand = (
  database: DatabaseSync,
  input: SetupApprovalInput,
) => ({
  actorId: input.actorId,
  aggregateId: input.sessionId,
  aggregateType: AGGREGATE_TYPE,
  commandId: input.commandId,
  eventPayloadJson: JSON.stringify({
    sessionId: input.sessionId,
    setupDigest: input.setupDigest,
    sourceWorkspaceId: input.sourceWorkspaceId,
  }),
  eventType: "session.setup.approved",
  expectedRevision: BigInt(
    getAggregateRevision(database, {
      aggregateId: input.sessionId,
      aggregateType: AGGREGATE_TYPE,
    }) ?? "0",
  ),
  method: METHOD,
  requestDigest: input.requestDigest,
  resultJson: JSON.stringify({
    sessionId: input.sessionId,
    setupDigest: input.setupDigest,
  }),
  targetId: input.sessionId,
  targetType: TARGET_TYPE,
});

/**
 * Records the confirmed script digest for the Project with its receipt and
 * event in one transaction, if the Project's approval is still the one the
 * preview saw. The Session's own revision does not move.
 */
export const approveSessionWorktreeSetup = (
  database: DatabaseSync,
  input: SetupApprovalInput,
  recordedAt: string,
): SessionSetupConfirmResult =>
  approvalFromCommand(
    input.commandId,
    commitCommandWithMutation({
      database,
      input: approvalCommand(database, input),
      mutate: () => {
        requireUnchanged(database, input);
        upsertApproval(database, input, recordedAt);
      },
      recordedAt,
    }),
  );
