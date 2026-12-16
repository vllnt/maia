import * as Schema from "effect/Schema";

import { commandReceiptEffectSchema } from "../../command-receipt/effect-schema.js";
import {
  aggregateRevisionEffectSchema,
  protocolIdentifierEffectSchema as id,
  recordedAtEffectSchema as at,
} from "../../envelope/effect-schema.js";
import { sessionDiffResultEffectSchema } from "../effect-schema.js";
import { sessionPreviewProof } from "../fields/effect-schema.js";

/** A full Git object id. */
const revision = sessionDiffResultEffectSchema.fields.baseRevision;

/** The checkpoints a coding Session keeps; the Node drops the oldest past this. */
export const SESSION_CHECKPOINTS_KEPT = 50;
/** The changed files a rewind preview lists; `totalChanges` counts them all. */
export const MAX_REWIND_PREVIEW_FILES = 500;

/** A checkpoint's number within its Session: the Node counts up from 1. */
const checkpointId = Schema.String.check(Schema.isPattern(/^[1-9]\d{0,8}$/u));
const path = Schema.String.check(Schema.isBetweenLength(1, 4096));
const count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

/**
 * A snapshot of a coding Session's worktree files: `turn` after one of its
 * turns ended, `rewind` of the files a rewind replaced, so the rewind can be
 * undone. `revision` is the Git commit that holds it.
 */
export const sessionCheckpointEffectSchema = Schema.Struct({
  createdAt: at,
  id: checkpointId,
  kind: Schema.Literals(["turn", "rewind"]),
  revision,
  turnId: Schema.optional(id),
}).check(
  Schema.makeFilter(
    (checkpoint) =>
      (checkpoint.kind === "turn") === (checkpoint.turnId !== undefined),
    { expected: "a turn checkpoint with its turn, a rewind one without" },
  ),
);

export const sessionCheckpointListParametersEffectSchema = Schema.Struct({
  sessionId: id,
});

/** The Session's checkpoints, oldest first. */
export const sessionCheckpointListResultEffectSchema = Schema.Struct({
  checkpoints: Schema.Array(sessionCheckpointEffectSchema).check(
    Schema.isMaxLength(SESSION_CHECKPOINTS_KEPT),
  ),
  method: Schema.Literal("session.checkpoint.list"),
  sessionId: id,
});

export const sessionCheckpointRewindPreviewParametersEffectSchema =
  Schema.Struct({
    checkpointId,
    commandId: id,
    sessionId: id,
  });

/**
 * What a person repeats to confirm a rewind: the checkpoint and its commit,
 * the tree the worktree held at the preview and the Session revision.
 */
const rewindConfirmation = {
  checkpointId,
  checkpointRevision: revision,
  commandId: id,
  expectedRevision: aggregateRevisionEffectSchema,
  ...sessionPreviewProof,
  sessionId: id,
  worktreeTree: revision,
};

export const sessionCheckpointRewindConfirmParametersEffectSchema =
  Schema.Struct(rewindConfirmation);

/**
 * What a rewind would change, read without changing anything: each file it
 * adds, rewrites or removes, and `unsaved`, the changed files holding work
 * no commit of the Session's branch has. The rewind keeps that work in a new
 * `rewind` checkpoint first, except an ignored or copied file it overwrites,
 * which no checkpoint holds.
 */
export const sessionCheckpointRewindPreviewResultEffectSchema = Schema.Struct({
  ...rewindConfirmation,
  changes: Schema.Array(
    Schema.Struct({
      change: Schema.Literals(["added", "modified", "deleted"]),
      path,
    }),
  ).check(Schema.isMaxLength(MAX_REWIND_PREVIEW_FILES)),
  method: Schema.Literal("session.checkpoint.rewind.preview"),
  totalChanges: count,
  unsaved: Schema.Array(path).check(
    Schema.isMaxLength(MAX_REWIND_PREVIEW_FILES),
  ),
}).check(
  Schema.makeFilter(
    (preview) => preview.totalChanges >= preview.changes.length,
    { expected: "a total covering the listed changes" },
  ),
);

/** The rewound worktree under its receipt; `kept` names the checkpoint of the files it replaced. */
export const sessionCheckpointRewindConfirmResultEffectSchema = Schema.Struct({
  checkpointId,
  delivery: Schema.Literals(["new", "duplicate"]),
  kept: checkpointId,
  method: Schema.Literal("session.checkpoint.rewind.confirm"),
  receipt: commandReceiptEffectSchema,
  sessionId: id,
}).check(
  Schema.makeFilter(
    (result) =>
      result.receipt.state === "succeeded" &&
      result.receipt.method === result.method &&
      result.receipt.target.type === "session" &&
      result.receipt.target.id === result.sessionId,
    { expected: "a rewind matching its receipt" },
  ),
);

export const sessionCheckpointRequestEffectSchema = Schema.Union([
  Schema.Struct({
    method: Schema.Literal("session.checkpoint.list"),
    parameters: sessionCheckpointListParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("session.checkpoint.rewind.preview"),
    parameters: sessionCheckpointRewindPreviewParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("session.checkpoint.rewind.confirm"),
    parameters: sessionCheckpointRewindConfirmParametersEffectSchema,
  }),
]);

export const sessionCheckpointResultEffectSchema = Schema.Union([
  sessionCheckpointListResultEffectSchema,
  sessionCheckpointRewindPreviewResultEffectSchema,
  sessionCheckpointRewindConfirmResultEffectSchema,
]);
