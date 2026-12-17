import {
  type SessionCheckpointRewindConfirmResult,
  sessionCheckpointRewindConfirmResultSchema,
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
import { hasActiveTurn } from "../../activity/index.js";

/** The journal's database, typed as the journal takes it. */
type Database = Parameters<typeof findPersistedCommand>[0];

const METHOD = "session.checkpoint.rewind.confirm";
/** Rewinds count their own revisions; the Session's revision does not move. */
const AGGREGATE_TYPE = "session-checkpoint";

/** Who rewound which Session to which checkpoint, under which command, and the checkpoint that kept the replaced files. */
export type RewindInput = {
  readonly actorId: string;
  readonly checkpointId: string;
  readonly commandId: string;
  /** The Session's revision the confirmation saw; any other refuses the receipt. */
  readonly expectedSessionRevision: string;
  readonly kept: string;
  readonly requestDigest: string;
  readonly sessionId: string;
};

const persistedRewind = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      checkpointId: Schema.String,
      kept: Schema.String,
      sessionId: Schema.String,
    }),
  ),
);

const rewindFromCommand = (
  commandId: string,
  persisted: PersistedCommandResult,
): SessionCheckpointRewindConfirmResult => {
  try {
    return sessionCheckpointRewindConfirmResultSchema.parse({
      ...persistedRewind(persisted.resultJson),
      delivery: persisted.duplicate ? "duplicate" : "new",
      method: METHOD,
      receipt: commandReceiptFromPersisted(commandId, persisted),
    });
  } catch (error) {
    if (error instanceof NodeRuntimeError) throw error;
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The persisted rewind is invalid.",
    );
  }
};

/** The rewind a command already recorded, so a retry replays it after its preview expired. */
export const replayRewind = (
  database: Database,
  input: Pick<RewindInput, "actorId" | "commandId" | "requestDigest">,
): SessionCheckpointRewindConfirmResult | undefined => {
  const persisted = findPersistedCommand(database, {
    ...input,
    method: METHOD,
  });
  return persisted === undefined
    ? undefined
    : rewindFromCommand(input.commandId, persisted);
};

/** Whether the Session has a turn waiting, dispatching or running: a rewind waits for it. */
export const turnActive = (database: Database, sessionId: string): boolean =>
  hasActiveTurn(database, sessionId);

/** A turn that started while the files were rewound refuses the receipt; the caller puts the files back. */
export const turnStarted = () =>
  makeNodeRuntimeError(
    "storage_conflict",
    "A turn of the Session started during the rewind; the Node put its files back.",
    true,
  );

/** The Session changed, or its worktree left `active`, during the rewind: the caller puts the files back. */
export const sessionMoved = () =>
  makeNodeRuntimeError(
    "storage_conflict",
    "The Session changed during the rewind; the Node put its files back.",
    true,
  );

/** Whether the Session is still at the revision the confirmation saw, with its worktree active. */
const sessionUnmoved = (database: Database, input: RewindInput): boolean =>
  database
    .prepare(
      `SELECT 1 AS unmoved FROM sessions
        JOIN session_worktrees USING (session_id)
        WHERE session_id = ? AND CAST(sessions.revision AS TEXT) = ?
          AND session_worktrees.state = 'active'`,
    )
    .get(input.sessionId, input.expectedSessionRevision) !== undefined;

const rewindCommand = (
  input: RewindInput,
  expectedRevision: bigint,
): Parameters<typeof commitCommandWithMutation>[0]["input"] => {
  const result = JSON.stringify({
    checkpointId: input.checkpointId,
    kept: input.kept,
    sessionId: input.sessionId,
  });
  return {
    actorId: input.actorId,
    aggregateId: input.sessionId,
    aggregateType: AGGREGATE_TYPE,
    commandId: input.commandId,
    eventPayloadJson: result,
    eventType: "session.checkpoint.rewound",
    expectedRevision,
    method: METHOD,
    requestDigest: input.requestDigest,
    resultJson: result,
    targetId: input.sessionId,
    targetType: "session",
  };
};

/**
 * Records a rewind with its receipt and event in one transaction, unless the
 * Session has a turn waiting or running by then, moved past the revision the
 * confirmation saw, or no longer has an active worktree.
 */
export const recordRewind = (
  database: Database,
  input: RewindInput,
  recordedAt: string,
): SessionCheckpointRewindConfirmResult => {
  const revision =
    getAggregateRevision(database, {
      aggregateId: input.sessionId,
      aggregateType: AGGREGATE_TYPE,
    }) ?? "0";
  return rewindFromCommand(
    input.commandId,
    commitCommandWithMutation({
      database,
      input: rewindCommand(input, BigInt(revision)),
      mutate: () => {
        if (hasActiveTurn(database, input.sessionId)) throw turnStarted();
        if (!sessionUnmoved(database, input)) throw sessionMoved();
      },
      recordedAt,
    }),
  );
};
