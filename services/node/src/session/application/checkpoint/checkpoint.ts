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

/** What rewinding to a checkpoint would change, read without writing. */
type RewindReview = Pick<
  SessionCheckpointRewindPreviewResult,
  "changes" | "checkpointRevision" | "totalChanges" | "unsaved" | "worktreeTree"
>;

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

/** The digest of what a preview binds, and the proof that lets its confirmation through until it expires. */
const sealRewind = (
  services: CheckpointServices,
  bound: Parameters<typeof rewindDigest>[1],
) => {
  const inputDigest = rewindDigest(services.actorId, bound);
  return previewDeadline.pipe(
    Effect.map((validUntil) => ({
      inputDigest,
      proof: services.database.previewProofs.seal(
        previewProofBinding(inputDigest, validUntil),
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
    ...(yield* sealRewind(services, bound)),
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
 * The rewind and its receipt under the Session's permit: no turn queued or
 * running, then the files, then the receipt, which puts the files back when
 * it fails. No turn claim runs until the rewind lets the permit go.
 */
const rewindHeld = Effect.fn("Session.rewindHeld")(function* (
  services: CheckpointServices,
  checkpoints: SessionCheckpointPort,
  {
    digest,
    parameters,
  }: { readonly digest: string; readonly parameters: Confirmation },
) {
  if (
    yield* services.database.sessionWorktrees.turnActive(parameters.sessionId)
  )
    return yield* Effect.fail(turnRuns());
  const kept = yield* checkpoints.rewind(parameters);
  return yield* undoUnrecorded(
    checkpoints,
    { kept, sessionId: parameters.sessionId },
    services.database.sessionWorktrees.recordRewind({
      actorId: services.actorId,
      checkpointId: parameters.checkpointId,
      commandId: parameters.commandId,
      kept,
      requestDigest: digest,
      sessionId: parameters.sessionId,
    }),
  );
});

/** A new confirmation: the preview's proof and the Session at its revision, then the rewind under the Session's permit. */
const confirmNew = Effect.fn("Session.rewindConfirmNew")(function* (
  services: CheckpointServices,
  parameters: Confirmation,
  digest: string,
) {
  const checkpoints = yield* requireCheckpoints(services);
  const { session } = yield* services.database.showSession(
    parameters.sessionId,
  );
  yield* requireConfirmation(services, session, {
    digest,
    operation: "rewind",
    parameters,
  });
  return yield* checkpoints.exclusive(
    session.id,
    rewindHeld(services, checkpoints, { digest, parameters }),
  );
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
  return prior ?? (yield* confirmNew(services, parameters, digest));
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
