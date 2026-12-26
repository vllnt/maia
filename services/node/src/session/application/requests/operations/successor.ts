import type { Session, SessionRole } from "@maiaos/protocol";
import { Clock, Effect } from "effect";

import type { ExecutorRegistry } from "../../../../harness/conversation/index.js";
import { makeNodeRuntimeError } from "../../../../runtime/errors/index.js";
import {
  type carriedBy,
  FORK_HANDOFF_TURN_LIMIT,
  forkHandoff,
} from "../../../handoff/index.js";
import {
  previewDeadline,
  previewProofBinding,
} from "../../../preview-proof/index.js";
import {
  type SessionToolSelection,
  successorToolSelection,
} from "../../../storage/index.js";
import { sessionCreateRequestDigest } from "../../../storage/record/index.js";
import { type ForkRerun, rerunLabel } from "../../fork/index.js";
import {
  isSameBinding,
  switchedExecutor,
  type SwitchTarget,
} from "../../switch/index.js";

import { OPERATOR_CREATOR, type SessionRequestServices } from "./contract.js";
import { type createSessionRequest, receiptedCreation } from "./create.js";

export type ForkBinding = Effect.Success<ReturnType<typeof forkBinding>>;

export const forkRefused = (message: string) =>
  Effect.fail(makeNodeRuntimeError("command_not_implemented", message));

/** The executor Session a fork or switch starts from, and the registry that holds its fork paths. */
const forkSource = (
  executors: ExecutorRegistry | undefined,
  source: Session,
  switching: boolean,
) => {
  const { containment, executor, id, worktree } = source;
  if (executor === undefined || executors === undefined)
    return forkRefused("This node forks a Session that has an executor.");
  if (containment !== undefined)
    return forkRefused(
      "A host-authority Session cannot be forked or switched.",
    );
  // A switch starts a new Session, and the worktree stays with this one; its
  // model and effort still change in place, from its next turn (MODEL-3).
  if (switching && worktree !== undefined)
    return forkRefused(
      `A coding Session cannot be switched: change its model or effort from its next turn with 'maia session set ${id} --model <id> --effort <level> --expected-revision <revision>', or fork it to continue its work in a new worktree.`,
    );
  return Effect.succeed({ executor, executors });
};

/**
 * A fork or switch needs an executor Session that runs without host authority
 * and a successor executor with a fork path; a missing path names both. A
 * switch also needs a Session without a worktree, which stays with its Session.
 * A switch lays its target over the Session's own binding and refuses one that
 * changes nothing.
 */
export const forkBinding = Effect.fn("Session.forkBinding")(function* (
  executors: ExecutorRegistry | undefined,
  source: Session,
  target?: SwitchTarget,
) {
  const from = yield* forkSource(executors, source, target !== undefined);
  const successor =
    target === undefined
      ? from.executor
      : switchedExecutor(from.executor, target);
  if (target !== undefined && isSameBinding(from.executor, successor))
    return yield* Effect.fail(
      makeNodeRuntimeError(
        "storage_conflict",
        "The Session already runs on that executor, connection and model.",
      ),
    );
  return {
    executor: successor,
    path: yield* from.executors.path(successor.kind, "fork"),
  };
});

/**
 * Refuses a successor this Node would not create or start now, with the
 * error that step would give: an account of another executor, one without a
 * free slot, or no room under the Node's limit. A create alone would succeed
 * and leave a Session that never takes its handoff, so a fork or switch
 * checks at its preview and again before it creates.
 */
export const requireSuccessorStart = Effect.fn("Session.requireSuccessorStart")(
  function* (services: SessionRequestServices, binding: ForkBinding) {
    const now = yield* Clock.currentTimeMillis;
    yield* services.database.requireSuccessorStart({
      executor: binding.executor,
      recordedAt: new Date(now).toISOString(),
    });
  },
);

/** Where a fork stops: a completed turn and, for a coding Session, the commit its worktree branches from; or a settled turn it reruns. */
export type ForkPoint = {
  readonly checkpoint?: string;
  readonly rerun?: ForkRerun;
  readonly turnId: string;
};

/**
 * A successor's role and parent wakes, the source's: a worker's successor
 * names the worker role; an orchestrator's takes the role by the Node's
 * default (D-480), so it claims no manager slot.
 */
const successorRole = (source: Session, role: SessionRole) => ({
  ...(role === "worker" ? { role } : {}),
  wakeOnChildSettle: source.wakeOnChildSettle === true,
});

/** What a fork or switch creates its successor from, beyond the source Session. */
type ForkCreation = {
  readonly binding: ForkBinding;
  readonly commandId: string;
  readonly fork?: ForkPoint & { readonly workspaceId: string };
  readonly role: SessionRole;
  readonly selection: SessionToolSelection;
};

/** A fork or switch carries the source's role, parent wakes and tool set to its successor. */
export const forkCreateRequest = (source: Session, input: ForkCreation) => {
  const { binding, commandId, fork, role, selection } = input;
  const { kind, ...settings } = binding.executor;
  const { path } = binding;
  return {
    method: "session.create" as const,
    parameters: {
      ...settings,
      commandId,
      executor: kind,
      expectedRevision: "0" as const,
      labels: {
        ["fork-of"]: source.id,
        ["fork-path"]: path,
        ...(fork?.rerun === undefined
          ? {}
          : { ["fork-rerun"]: rerunLabel(fork.rerun) }),
        ...(fork === undefined ? {} : { ["fork-turn"]: fork.turnId }),
      },
      ...successorRole(source, role),
      ...successorToolSelection(selection, kind),
      workspaceId: fork?.workspaceId ?? source.workspaceId,
      ...(fork?.checkpoint === undefined
        ? {}
        : { worktree: { baseRef: fork.checkpoint } }),
    },
  };
};

/** What an earlier attempt of this fork or switch receipted, when one did. */
export const priorCreation = (
  services: SessionRequestServices,
  create: ReturnType<typeof forkCreateRequest>,
) =>
  receiptedCreation(services, create, {
    creator: OPERATOR_CREATOR,
    requestDigest: sessionCreateRequestDigest(create.parameters),
  });

/** A fork or switch its command already created replays; a new one needs room to start. */
export const requireRoomUnlessCreated = Effect.fn(
  "Session.requireRoomUnlessCreated",
)(function* (
  services: SessionRequestServices,
  create: ReturnType<typeof forkCreateRequest>,
  binding: ForkBinding,
) {
  if ((yield* priorCreation(services, create)) === undefined)
    yield* requireSuccessorStart(services, binding);
});

export type SuccessorRerun = {
  readonly beforeTurnId: string;
  readonly carried: readonly NonNullable<ReturnType<typeof carriedBy>>[];
  readonly text: string;
};

/**
 * The Session a create made. A fork that reruns a turn also returns
 * `handoff`, the text of its first turn: the turns the rerun turn carried
 * from its own source, the source's completed turns before that turn, then
 * its prompt. Any other fork or switch starts idle: the Node
 * puts the source's turns before the first message it receives.
 */
export const successorOf = Effect.fn("Session.successor")(function* (
  services: SessionRequestServices,
  source: Session,
  input: {
    readonly binding: ForkBinding;
    readonly created: Effect.Success<ReturnType<typeof createSessionRequest>>;
    readonly rerun?: SuccessorRerun;
  },
) {
  const { binding, created, rerun } = input;
  const successor = {
    ...created,
    path: binding.path,
    sourceSessionId: source.id,
  };
  if (rerun === undefined) return successor;
  const turns = yield* services.database.listCompletedTurns({
    asOf: created.session.createdAt,
    end: { beforeTurnId: rerun.beforeTurnId },
    limit: FORK_HANDOFF_TURN_LIMIT + 1,
    sessionId: source.id,
  });
  return {
    ...successor,
    handoff: forkHandoff(source.id, [...rerun.carried, ...turns], rerun.text),
  };
});

/** What a fork or switch preview proves: its input digest, sealed with its deadline, and the path the successor takes. */
export const sealedPreview = Effect.fn("Session.sealedPreview")(function* (
  services: SessionRequestServices,
  input: { readonly inputDigest: string; readonly path: ForkBinding["path"] },
) {
  const validUntil = yield* previewDeadline;
  return {
    ...input,
    proof: services.database.previewProofs.seal(
      previewProofBinding(input.inputDigest, validUntil),
    ),
    validUntil,
  };
});
