import type {
  LocalNodeRequestPayload,
  Session,
  SessionSetupConfirmResult,
  SessionSetupPreviewResult,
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

type SetupRequest = Extract<
  LocalNodeRequestPayload,
  {
    readonly method: "session.setup.confirm" | "session.setup.preview";
  }
>;

type SetupConfirmation = Extract<
  SetupRequest,
  { readonly method: "session.setup.confirm" }
>["parameters"];

/** Who confirmed under which command, and for what request. */
type Confirmer = {
  readonly actorId: string;
  readonly commandId: string;
  readonly requestDigest: string;
};

type Result<TValue> = Effect.Effect<TValue, NodeRuntimeError>;

/** A script's command and the digest of each file it names. */
type ScriptView = {
  readonly command: readonly string[];
  readonly files: readonly {
    readonly path: string;
    readonly sha256: string;
  }[];
};

/** What a person reviews: the scripts with their one digest, their Project and the approval the Project holds. */
type Review = {
  readonly approved: boolean;
  readonly dev?: ScriptView;
  readonly previousDigest?: string;
  readonly script: ScriptView & { readonly digest: string };
  readonly sourceWorkspaceId: string;
  readonly teardown?: ScriptView;
};

/**
 * What a setup request needs, named by use so the Node's database and its
 * worktree service fit it: who acts, the proofs previews mint, the Session's
 * revision, its Project's approval and the script a confirmation approves.
 */
export type SetupServices = {
  readonly actorId: string;
  readonly database: {
    readonly previewProofs: PreviewProofs;
    readonly sessionWorktrees: {
      readonly read: (
        sessionId: string,
      ) => Result<undefined | { readonly sourceWorkspaceId: string }>;
      readonly readSetupApproval: (
        sourceWorkspaceId: string,
      ) => Result<string | undefined>;
      readonly replaySetupApproval: (
        identity: Confirmer,
      ) => Result<SessionSetupConfirmResult | undefined>;
    };
    readonly showSession: (
      sessionId: string,
    ) => Result<{ readonly session: Session }>;
  };
  readonly worktrees: {
    readonly approveSetup: (
      input: Confirmer & {
        readonly previousDigest?: string;
        readonly sessionId: string;
        readonly setupDigest: string;
      },
    ) => Result<SessionSetupConfirmResult>;
    readonly reviewSetup: (sessionId: string) => Result<Review>;
  };
};

/** What a preview binds: the operation, the actor, the command, the Session at its revision, its Project and the script digest. */
const setupInputDigest = (
  actorId: string,
  input: Pick<
    SetupConfirmation,
    "commandId" | "expectedRevision" | "sessionId" | "setupDigest"
  > & { readonly sourceWorkspaceId: string },
): string =>
  hash(
    canonicalJson({
      actorId,
      commandId: input.commandId,
      expectedRevision: input.expectedRevision,
      method: "session.setup.confirm",
      sessionId: input.sessionId,
      setupDigest: input.setupDigest,
      sourceWorkspaceId: input.sourceWorkspaceId,
    }),
  );

/**
 * What the proof seals beside the digest: the approval the Project held at the
 * preview. The digest cannot carry it, because a retry after the approval must
 * still replay its receipt. Another Session's confirmation after the preview
 * changes it, and the earlier preview no longer confirms.
 */
const approvalBound = (previousDigest: string | undefined): string =>
  previousDigest ?? "";

/** What a preview binds beside the Project: the command, the Session at its revision and the script. */
const previewBound = (commandId: string, session: Session, review: Review) => ({
  commandId,
  expectedRevision: session.revision,
  sessionId: session.id,
  setupDigest: review.script.digest,
});

/** The script the Session's worktree would run and whether its Project has confirmed it; nothing persists until the confirmation. */
const previewSetup = Effect.fn("Session.setupPreview")(function* (
  services: SetupServices,
  request: Extract<SetupRequest, { readonly method: "session.setup.preview" }>,
) {
  const { commandId, sessionId } = request.parameters;
  const { session } = yield* services.database.showSession(sessionId);
  const review = yield* services.worktrees.reviewSetup(sessionId);
  const validUntil = yield* previewDeadline;
  const bound = previewBound(commandId, session, review);
  const inputDigest = setupInputDigest(services.actorId, {
    ...bound,
    sourceWorkspaceId: review.sourceWorkspaceId,
  });
  const binding = previewProofBinding(
    inputDigest,
    validUntil,
    approvalBound(review.previousDigest),
  );
  return {
    ...bound,
    approved: review.approved,
    ...(review.dev === undefined ? {} : { dev: review.dev }),
    inputDigest,
    method: "session.setup.preview" as const,
    proof: services.database.previewProofs.seal(binding),
    setup: { command: review.script.command, files: review.script.files },
    ...(review.teardown === undefined ? {} : { teardown: review.teardown }),
    validUntil,
  } satisfies SessionSetupPreviewResult;
});

/** The Session's own worktree, which a coding Session has. */
const requireWorktree = Effect.fn("Session.setupWorktree")(function* (
  services: SetupServices,
  sessionId: string,
) {
  const worktree = yield* services.database.sessionWorktrees.read(sessionId);
  if (worktree === undefined)
    return yield* Effect.fail(
      makeNodeRuntimeError(
        "configuration_invalid",
        "The Session has no worktree of its own; a coding Session has one.",
      ),
    );
  return worktree;
});

/** A confirmation this Node's preview minted: for the Session revision and the Project approval it saw. */
const confirmNew = Effect.fn("Session.setupConfirmNew")(function* (
  services: SetupServices,
  input: {
    readonly digest: string;
    readonly identity: Confirmer;
    readonly parameters: SetupConfirmation;
    readonly sourceWorkspaceId: string;
  },
) {
  const { digest, identity, parameters, sourceWorkspaceId } = input;
  const { session } = yield* services.database.showSession(
    parameters.sessionId,
  );
  const previousDigest =
    yield* services.database.sessionWorktrees.readSetupApproval(
      sourceWorkspaceId,
    );
  yield* requireConfirmation(services, session, {
    bound: approvalBound(previousDigest),
    digest,
    operation: "setup",
    parameters,
  });
  return yield* services.worktrees.approveSetup({
    ...identity,
    ...(previousDigest === undefined ? {} : { previousDigest }),
    sessionId: parameters.sessionId,
    setupDigest: parameters.setupDigest,
  });
});

/**
 * Confirms the script for the Session's Project under its own receipt, so a
 * retry replays it even after the preview expired. A new confirmation covers
 * the script the worktree still holds.
 */
const confirmSetup = Effect.fn("Session.setupConfirm")(function* (
  services: SetupServices,
  request: Extract<SetupRequest, { readonly method: "session.setup.confirm" }>,
) {
  const { parameters } = request;
  const { sourceWorkspaceId } = yield* requireWorktree(
    services,
    parameters.sessionId,
  );
  const digest = setupInputDigest(services.actorId, {
    ...parameters,
    sourceWorkspaceId,
  });
  const identity = {
    actorId: services.actorId,
    commandId: parameters.commandId,
    requestDigest: digest,
  };
  const prior =
    yield* services.database.sessionWorktrees.replaySetupApproval(identity);
  return (
    prior ??
    (yield* confirmNew(services, {
      digest,
      identity,
      parameters,
      sourceWorkspaceId,
    }))
  );
});

export const executeSetupRequest = (
  services: SetupServices,
  request: SetupRequest,
): Effect.Effect<
  SessionSetupConfirmResult | SessionSetupPreviewResult,
  NodeRuntimeError
> =>
  request.method === "session.setup.preview"
    ? previewSetup(services, request)
    : confirmSetup(services, request);
