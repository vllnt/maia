import type {
  LocalNodeRequestPayload,
  Session,
  SessionCheckpointListResult,
  SessionCheckpointRewindConfirmResult,
  SessionCheckpointRewindPreviewResult,
} from "@maiaos/protocol";
import { Effect } from "effect";

import { canonicalJson, hash } from "../../../canonical-json/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../runtime/errors/index.js";
import {
  previewDeadline,
  previewProofBinding,
  type PreviewProofs,
  requireConfirmation,
} from "../../preview-proof/index.js";

type CheckpointRequest = Extract<
  LocalNodeRequestPayload,
  { readonly method: `session.checkpoint.${string}` }
>;

type Confirmation = Extract<
  CheckpointRequest,
  { readonly method: "session.checkpoint.rewind.confirm" }
>["parameters"];

type PreviewParameters = Extract<
  CheckpointRequest,
  { readonly method: "session.checkpoint.rewind.preview" }
>["parameters"];

type Result<TValue> = Effect.Effect<TValue, NodeRuntimeError>;

type Checkpoint = SessionCheckpointListResult["checkpoints"][number];

/**
 * What rewinding to a checkpoint would change, read without writing, and the
 * files outside any checkpoint it would replace.
 */
type RewindReview = Pick<
  SessionCheckpointRewindPreviewResult,
  "changes" | "checkpointRevision" | "totalChanges" | "unsaved" | "worktreeTree"
> & { readonly replaced: readonly string[] };

/**
 * The checkpoints of a coding Session's worktree, as the worktree service
 * keeps them: list, review and rewind, and the undo of a rewind whose receipt
 * failed.
 */
export type SessionCheckpointPort = {
  /** Runs `effect` while it holds the Session's one permit, which a turn's claim also takes. */
  readonly exclusive: <TValue>(
    sessionId: string,
    effect: Result<TValue>,
  ) => Result<TValue>;
  readonly list: (sessionId: string) => Result<readonly Checkpoint[]>;
  readonly review: (
    sessionId: string,
    checkpointId: string,
  ) => Result<RewindReview>;
  readonly rewind: (
    input: Pick<
      Confirmation,
      | "checkpointId"
      | "checkpointRevision"
      | "commandId"
      | "sessionId"
      | "worktreeTree"
    >,
  ) => Result<string>;
  readonly undo: (sessionId: string, kept: string) => Result<void>;
};

/** The rewind receipts the store keeps. */
type RewindStore = {
  readonly recordRewind: (input: {
    readonly actorId: string;
    readonly checkpointId: string;
    readonly commandId: string;
    readonly expectedSessionRevision: string;
    readonly kept: string;
    readonly requestDigest: string;
    readonly sessionId: string;
  }) => Result<SessionCheckpointRewindConfirmResult>;
  readonly replayRewind: (input: {
    readonly actorId: string;
    readonly commandId: string;
    readonly requestDigest: string;
  }) => Result<SessionCheckpointRewindConfirmResult | undefined>;
  readonly turnActive: (sessionId: string) => Result<boolean>;
};

/** What a checkpoint request needs: who acts, the proofs previews mint, the Session, its rewind receipts and its worktree's checkpoints. */
export type CheckpointServices = {
  readonly actorId: string;
  /** Absent on a Node that runs no coding Session. */
  readonly checkpoints?: SessionCheckpointPort;
  readonly database: {
    readonly previewProofs: PreviewProofs;
    readonly sessionWorktrees: RewindStore;
    readonly showSession: (
      sessionId: string,
    ) => Result<{ readonly session: Session }>;
  };
};

export const isSessionCheckpointRequest = (request: {
  readonly method: string;
}): request is CheckpointRequest =>
  request.method.startsWith("session.checkpoint.");

const requireCheckpoints = (
  services: CheckpointServices,
): Result<SessionCheckpointPort> =>
  services.checkpoints === undefined
    ? Effect.fail(
        makeNodeRuntimeError(
          "configuration_invalid",
          "This Node runs no coding Session, so it keeps no checkpoints.",
        ),
      )
    : Effect.succeed(services.checkpoints);

/** What a preview binds: the operation, the actor, the command, the Session at its revision, the checkpoint and the worktree's tree. */
const rewindDigest = (
  actorId: string,
  input: Omit<Confirmation, "inputDigest" | "proof" | "validUntil">,
): string =>
  hash(
    canonicalJson({
      actorId,
      checkpointId: input.checkpointId,
      checkpointRevision: input.checkpointRevision,
      commandId: input.commandId,
      expectedRevision: input.expectedRevision,
      method: "session.checkpoint.rewind.confirm",
      sessionId: input.sessionId,
      worktreeTree: input.worktreeTree,
    }),
  );

/**
 * The files outside any checkpoint the rewind would replace, as the proof
 * binds them: one created or removed since the preview voids it.
 */
const replacedBound = (review: Pick<RewindReview, "replaced">): string =>
  hash(canonicalJson(review.replaced.toSorted()));

/** The digest of what a preview binds, and the proof that lets its confirmation through until it expires. */
const sealRewind = (
  services: CheckpointServices,
  bound: Parameters<typeof rewindDigest>[1],
  replaced: string,
) => {
  const inputDigest = rewindDigest(services.actorId, bound);
  return previewDeadline.pipe(
    Effect.map((validUntil) => ({
      inputDigest,
      proof: services.database.previewProofs.seal(
        previewProofBinding(inputDigest, validUntil, replaced),
      ),
      validUntil,
    })),
  );
};

const previewRewind = Effect.fn("Session.rewindPreview")(function* (
  services: CheckpointServices,
  parameters: PreviewParameters,
) {
  const checkpoints = yield* requireCheckpoints(services);
  const { session } = yield* services.database.showSession(
    parameters.sessionId,
  );
  const review = yield* checkpoints.review(
    parameters.sessionId,
    parameters.checkpointId,
  );
  const bound = {
    checkpointId: parameters.checkpointId,
    checkpointRevision: review.checkpointRevision,
    commandId: parameters.commandId,
    expectedRevision: session.revision,
    sessionId: session.id,
    worktreeTree: review.worktreeTree,
  };
  return {
    ...bound,
    ...(yield* sealRewind(services, bound, replacedBound(review))),
    changes: review.changes,
    method: "session.checkpoint.rewind.preview" as const,
    totalChanges: review.totalChanges,
    unsaved: review.unsaved,
  } satisfies SessionCheckpointRewindPreviewResult;
});

const turnRuns = () =>
  makeNodeRuntimeError(
    "storage_conflict",
    "A turn of the Session is queued or runs; rewind it once the turn ends.",
    true,
  );

/** Puts back the files a rewind replaced when its receipt fails, then fails as it did. */
const undoUnrecorded = <TValue>(
  checkpoints: SessionCheckpointPort,
  input: { readonly kept: string; readonly sessionId: string },
  recorded: Result<TValue>,
): Result<TValue> =>
  recorded.pipe(
    Effect.tapError(() =>
      checkpoints.undo(input.sessionId, input.kept).pipe(
        Effect.catch((error) =>
          Effect.logError(
            "maia.node.session_rewind_undo_failed",
            new Map<string, unknown>([
              ["code", error.code],
              ["kept", input.kept],
              ["sessionId", input.sessionId],
            ]),
          ),
        ),
      ),
    ),
  );

/**
 * The files, then the receipt, which puts the files back when it fails. It
 * runs to its end once it starts: an interruption between the files and the
 * receipt would leave them rewound with no receipt.
 */
const rewindRecorded = (
  services: CheckpointServices,
  checkpoints: SessionCheckpointPort,
  {
    digest,
    parameters,
  }: { readonly digest: string; readonly parameters: Confirmation },
): Result<SessionCheckpointRewindConfirmResult> =>
  checkpoints.rewind(parameters).pipe(
    Effect.flatMap((kept) =>
      undoUnrecorded(
        checkpoints,
        { kept, sessionId: parameters.sessionId },
        services.database.sessionWorktrees.recordRewind({
          actorId: services.actorId,
          checkpointId: parameters.checkpointId,
          commandId: parameters.commandId,
          expectedSessionRevision: parameters.expectedRevision,
          kept,
          requestDigest: digest,
          sessionId: parameters.sessionId,
        }),
      ),
    ),
    Effect.uninterruptible,
  );

/** The preview's proof, with the files outside any checkpoint it would replace unchanged, and the Session at its revision. */
const requirePreviewed = Effect.fn("Session.rewindPreviewed")(function* (
  services: CheckpointServices,
  checkpoints: SessionCheckpointPort,
  input: { readonly digest: string; readonly parameters: Confirmation },
) {
  const { session } = yield* services.database.showSession(
    input.parameters.sessionId,
  );
  const review = yield* checkpoints.review(
    input.parameters.sessionId,
    input.parameters.checkpointId,
  );
  yield* requireConfirmation(services, session, {
    bound: replacedBound(review),
    digest: input.digest,
    operation: "rewind",
    parameters: input.parameters,
  });
});

/**
 * A rewind under the Session's permit, which every write to its files takes:
 * a retry replays its receipt; otherwise the preview's proof, with the files
 * outside any checkpoint it would replace unchanged, and the Session at its
 * revision, then no turn queued or running, then the files and the receipt.
 */
const rewindHeld = Effect.fn("Session.rewindHeld")(function* (
  services: CheckpointServices,
  checkpoints: SessionCheckpointPort,
  {
    digest,
    parameters,
  }: { readonly digest: string; readonly parameters: Confirmation },
) {
  const prior = yield* services.database.sessionWorktrees.replayRewind({
    actorId: services.actorId,
    commandId: parameters.commandId,
    requestDigest: digest,
  });
  if (prior !== undefined) return prior;
  yield* requirePreviewed(services, checkpoints, { digest, parameters });
  if (
    yield* services.database.sessionWorktrees.turnActive(parameters.sessionId)
  )
    return yield* Effect.fail(turnRuns());
  return yield* rewindRecorded(services, checkpoints, { digest, parameters });
});

/** Rewinds under its own receipt, so a retry replays it even after the preview expired. */
const confirmRewind = Effect.fn("Session.rewindConfirm")(function* (
  services: CheckpointServices,
  parameters: Confirmation,
) {
  const digest = rewindDigest(services.actorId, parameters);
  const prior = yield* services.database.sessionWorktrees.replayRewind({
    actorId: services.actorId,
    commandId: parameters.commandId,
    requestDigest: digest,
  });
  if (prior !== undefined) return prior;
  const checkpoints = yield* requireCheckpoints(services);
  return yield* checkpoints.exclusive(
    parameters.sessionId,
    rewindHeld(services, checkpoints, { digest, parameters }),
  );
});

const listSessionCheckpoints = (
  services: CheckpointServices,
  sessionId: string,
): Result<SessionCheckpointListResult> =>
  requireCheckpoints(services).pipe(
    Effect.flatMap((checkpoints) => checkpoints.list(sessionId)),
    Effect.map((checkpoints) => ({
      checkpoints,
      method: "session.checkpoint.list" as const,
      sessionId,
    })),
  );

/** Lists a coding Session's checkpoints, or previews or confirms a rewind to one. */
export const executeCheckpointRequest = (
  services: CheckpointServices,
  request: CheckpointRequest,
): Result<
  | SessionCheckpointListResult
  | SessionCheckpointRewindConfirmResult
  | SessionCheckpointRewindPreviewResult
> => {
  switch (request.method) {
    case "session.checkpoint.list":
      return listSessionCheckpoints(services, request.parameters.sessionId);
    case "session.checkpoint.rewind.confirm":
      return confirmRewind(services, request.parameters);
    case "session.checkpoint.rewind.preview":
      return previewRewind(services, request.parameters);
  }
};
