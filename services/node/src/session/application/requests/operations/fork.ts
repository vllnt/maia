import type { Session } from "@maiaos/protocol";
import { Effect } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../../runtime/errors/index.js";
import { carriedBy } from "../../../handoff/index.js";
import {
  previewConflict,
  requireConfirmation,
} from "../../../preview-proof/index.js";
import { forkDigest, type ForkRerun } from "../../fork/index.js";

import {
  LOCAL_USER_ACTOR_ID,
  requireWorktrees,
  type SessionRequest,
  type SessionRequestServices,
} from "./contract.js";
import { createSessionRequest } from "./create.js";
import {
  type ForkBinding,
  forkBinding,
  forkCreateRequest,
  type ForkPoint,
  forkRefused,
  priorCreation,
  requireRoomUnlessCreated,
  requireSuccessorStart,
  sealedPreview,
  successorOf,
} from "./successor.js";

/** The completed turn a fork stops at: the one named, else the newest. */
const forkTurn = Effect.fn("Session.forkTurn")(function* (
  services: SessionRequestServices,
  sessionId: string,
  turnId: string | undefined,
) {
  const turn = yield* services.database.readForkTurn({
    sessionId,
    ...(turnId === undefined ? {} : { turnId }),
  });
  return (
    turn ??
    (yield* Effect.fail(
      makeNodeRuntimeError(
        "resource_not_found",
        turnId === undefined
          ? "The Session has no completed turn to fork at."
          : "The Session has no completed turn with that ID.",
      ),
    ))
  );
});

/** The settled turn a fork reruns; its worktree holds no state from before it, so a coding Session reruns none. */
const rerunTurn = Effect.fn("Session.rerunTurn")(function* (
  services: SessionRequestServices,
  source: Session,
  turnId: string,
) {
  const turn = yield* services.database.readRerunTurn({
    sessionId: source.id,
    turnId,
  });
  if (turn === undefined)
    return yield* Effect.fail(
      makeNodeRuntimeError(
        "resource_not_found",
        "The Session has no settled turn with that ID.",
      ),
    );
  if (source.worktree !== undefined)
    return yield* forkRefused(
      "A coding Session cannot rerun a turn: its worktree keeps no state from before it. Fork it at its newest turn instead.",
    );
  if (turn.sentFiles)
    return yield* forkRefused(
      "This turn sent files, and a rerun carries its text alone. Fork at the turn before it and send the files again.",
    );
  return turn;
});

/**
 * The turn a fork reruns and its prompt, again or edited; none for a fork
 * that starts idle. A turn that took the source's own handoff reruns its
 * message, and the successor keeps the turns that handoff carried.
 */
const rerunOf = Effect.fn("Session.rerunOf")(function* (
  services: SessionRequestServices,
  source: Session,
  { rerun, turnId }: Pick<ForkConfirmation, "rerun" | "turnId">,
) {
  if (rerun === undefined) return {};
  const turn = yield* rerunTurn(services, source, turnId);
  const carried = carriedBy(turn);
  return {
    rerun: {
      beforeTurnId: turnId,
      carried: carried === undefined ? [] : [carried],
      text: rerun.text ?? carried?.message ?? turn.inputText,
    },
  };
});

/**
 * Where a fork stops: its turn and, for a coding Session, the checkpoint. A
 * worktree holds no state per turn, so a coding Session forks at its newest
 * turn alone and reruns none.
 */
const forkPoint = Effect.fn("Session.forkPoint")(function* (
  services: SessionRequestServices,
  source: Session,
  { rerun, turnId }: { readonly rerun?: ForkRerun; readonly turnId?: string },
): Effect.fn.Return<ForkPoint, NodeRuntimeError> {
  if (rerun !== undefined && turnId !== undefined)
    return { rerun, turnId: (yield* rerunTurn(services, source, turnId)).id };
  const turn = yield* forkTurn(services, source.id, turnId);
  if (source.worktree === undefined) return { turnId: turn.id };
  if (!turn.newest)
    return yield* forkRefused(
      "A coding Session forks at its newest turn: its worktree keeps no earlier checkpoint.",
    );
  const worktrees = yield* requireWorktrees(services);
  return {
    checkpoint: yield* worktrees.checkpoint(source.id),
    turnId: turn.id,
  };
});

/** The Workspace a fork's Session lives in: the source's own or, for a coding Session, the repository its worktree branched from. */
const forkWorkspaceId = Effect.fn("Session.forkWorkspaceId")(function* (
  services: SessionRequestServices,
  source: Session,
) {
  if (source.worktree === undefined) return source.workspaceId;
  const record = yield* services.database.sessionWorktrees.read(source.id);
  if (record === undefined)
    return yield* Effect.fail(
      makeNodeRuntimeError(
        "storage_corrupt",
        "The coding Session has no worktree record.",
      ),
    );
  return record.sourceWorkspaceId;
});

type ForkConfirmation = Extract<
  SessionRequest,
  { readonly method: "session.fork.confirm" }
>["parameters"];

/** A new fork confirmation is one this Node minted, for the checkpoint the Session's worktree still holds and a successor it has room to start. */
const requireForkConfirmation = Effect.fn("Session.requireForkConfirmation")(
  function* (
    services: SessionRequestServices,
    source: Session,
    {
      binding,
      parameters,
    }: { readonly binding: ForkBinding; readonly parameters: ForkConfirmation },
  ) {
    yield* requireConfirmation(services, source, {
      digest: forkDigest(LOCAL_USER_ACTOR_ID, parameters),
      operation: "fork",
      parameters,
    });
    const point = yield* forkPoint(services, source, parameters);
    if (point.checkpoint !== parameters.checkpoint)
      return yield* previewConflict(
        "The Session's worktree changed since the fork preview.",
        true,
      );
    yield* requireSuccessorStart(services, binding);
  },
);

/** The create a confirmed fork sends: the fork turn, the checkpoint and the Workspace to branch from. */
const forkCreation = Effect.fn("Session.forkCreation")(function* (
  services: SessionRequestServices,
  source: Session,
  input: {
    readonly binding: ForkBinding;
    readonly parameters: Pick<
      ForkConfirmation,
      "checkpoint" | "commandId" | "rerun" | "turnId"
    >;
  },
) {
  const { binding, parameters } = input;
  return forkCreateRequest(source, {
    binding,
    commandId: parameters.commandId,
    fork: {
      ...(parameters.checkpoint === undefined
        ? {}
        : { checkpoint: parameters.checkpoint }),
      ...(parameters.rerun === undefined ? {} : { rerun: parameters.rerun }),
      turnId: parameters.turnId,
      workspaceId: yield* forkWorkspaceId(services, source),
    },
    role: (yield* services.database.readSessionLineage(source.id)).role,
    selection:
      (yield* services.database.readSessionToolSelection(source.id)) ?? {},
  });
});

/** What a fork will do, refused here when its turn, checkpoint or executor path is missing; nothing persists until the confirmation. */
export const forkPreviewRequest = Effect.fn("Session.forkPreview")(function* (
  services: SessionRequestServices,
  request: Extract<SessionRequest, { readonly method: "session.fork.preview" }>,
) {
  const { commandId, sessionId } = request.parameters;
  const { session: source } = yield* services.database.showSession(sessionId);
  const binding = yield* forkBinding(services.executors, source);
  const point = yield* forkPoint(services, source, request.parameters);
  const create = yield* forkCreation(services, source, {
    binding,
    parameters: { ...point, commandId },
  });
  yield* requireRoomUnlessCreated(services, create, binding);
  const bound = {
    ...point,
    commandId,
    expectedRevision: source.revision,
    sessionId,
  };
  return {
    ...bound,
    ...(yield* sealedPreview(services, {
      inputDigest: forkDigest(LOCAL_USER_ACTOR_ID, bound),
      path: binding.path,
    })),
    method: "session.fork.preview" as const,
  };
});

/**
 * A fork creates a Session under a create receipt, so a retry replays it even
 * after the preview expires. It starts idle and takes the source's turns up
 * to the fork turn with its first message; a rerun returns the handoff for its
 * first turn instead: the turns before it and its prompt, again or edited. A coding Session's successor gets its own
 * worktree, added in the repository, so the source's worktree stays unchanged.
 */
export const forkConfirmRequest = Effect.fn("Session.forkConfirm")(function* (
  services: SessionRequestServices,
  request: Extract<SessionRequest, { readonly method: "session.fork.confirm" }>,
) {
  const { parameters } = request;
  const { session: source } = yield* services.database.showSession(
    parameters.sessionId,
  );
  const binding = yield* forkBinding(services.executors, source);
  const create = yield* forkCreation(services, source, { binding, parameters });
  const prior = yield* priorCreation(services, create);
  if (prior === undefined)
    yield* requireForkConfirmation(services, source, { binding, parameters });
  const created = prior ?? (yield* createSessionRequest(services, create));
  const successor = yield* successorOf(services, source, {
    binding,
    created,
    ...(yield* rerunOf(services, source, parameters)),
  });
  return { ...successor, method: "session.fork.confirm" as const };
});
