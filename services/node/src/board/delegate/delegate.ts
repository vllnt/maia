import {
  type BoardTask,
  type BoardTaskDelegateConfirmResult,
  type BoardTaskDelegatePreviewResult,
  type SessionCreateParameters,
  sessionCreateParametersSchema,
} from "@maiaos/protocol";
import { Clock, Effect } from "effect";

import { canonicalJson, hash } from "../../canonical-json/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import {
  previewDeadline,
  previewProofBinding,
  type PreviewProofs,
} from "../../session/preview-proof/index.js";
import type {
  BoardCaller,
  BoardDelegateRequest,
  BoardStore,
} from "../index.js";

import { goalDraftOf } from "./draft.js";
import {
  recordDelegation,
  recordedDelegation,
  requireDelegable,
} from "./record.js";

type Parameters<TMethod extends BoardDelegateRequest["method"]> = Extract<
  BoardDelegateRequest,
  { readonly method: TMethod }
>["parameters"];

type ConfirmRequest = Extract<
  BoardDelegateRequest,
  { readonly method: "board.task.delegate.confirm" }
>;

/**
 * The Session side of a delegation, which the Node composes, each as the
 * confirming person `actorId`: a create under a command ID, which a retry
 * with that ID answers again, and a stop that undoes a create whose claim
 * lost its race.
 */
export type DelegateSessions = {
  readonly create: (
    parameters: SessionCreateParameters,
    actorId: string,
  ) => Effect.Effect<
    { readonly id: string; readonly role?: string },
    NodeRuntimeError
  >;
  readonly stop: (
    input: { readonly commandId: string; readonly sessionId: string },
    actorId: string,
  ) => Effect.Effect<void, NodeRuntimeError>;
};

export type DelegateServices = {
  readonly board: BoardStore;
  readonly previewProofs: PreviewProofs;
  readonly sessions: DelegateSessions;
};

const MAX_TITLE_CHARACTERS = 80;

/** The task's title within a Session title's bound, cut at whole characters. */
const sessionTitleOf = (title: string): string =>
  Array.from(new Intl.Segmenter().segment(title), ({ segment }) => segment)
    .slice(0, MAX_TITLE_CHARACTERS)
    .join("")
    .trim();

/** The `session.create` a delegation makes: a worker in the task's Workspace with its goal, labelled with the task. */
const sessionCreateOf = (
  parameters: Parameters<"board.task.delegate.preview">,
  task: BoardTask,
): SessionCreateParameters => {
  const { commandId, connectionId, executor, model } = parameters;
  return {
    commandId: `${commandId}.session`,
    ...(connectionId === undefined ? {} : { connectionId }),
    ...(executor === undefined ? {} : { executor }),
    expectedRevision: "0",
    goal: goalDraftOf(task),
    labels: { task: task.id },
    ...(model === undefined ? {} : { model }),
    role: "worker",
    title: sessionTitleOf(task.title),
    workspaceId: task.workspaceId,
  };
};

/** The task a person may delegate now and the create its delegation would make, refused as `session.create` would refuse it. */
const requireCreatable = (
  services: DelegateServices,
  caller: BoardCaller,
  parameters: Parameters<"board.task.delegate.preview">,
) =>
  Effect.flatMap(
    services.board.inspect(caller, (context) =>
      requireDelegable(context, parameters),
    ),
    (task) => {
      const create = sessionCreateOf(parameters, task);
      return sessionCreateParametersSchema.safeParse(create).success
        ? Effect.succeed({ create, task })
        : Effect.fail(
            makeNodeRuntimeError(
              "frame_invalid",
              "The executor and model do not form a Session the Node can create; name a Connection or an executor that takes them.",
            ),
          );
    },
  );

/** What a preview seals and its confirmation repeats: the actor, the request and the Session it would create. */
const delegateDigest = (
  actorId: string,
  parameters: Parameters<"board.task.delegate.preview">,
  create: SessionCreateParameters,
): string => {
  const { commandId, expectedRevision, taskId } = parameters;
  return hash(
    canonicalJson({
      actorId,
      commandId,
      create,
      expectedRevision,
      method: "board.task.delegate.confirm",
      taskId,
    }),
  );
};

const previewOf = Effect.fn("Board.previewDelegation")(function* (
  services: DelegateServices,
  caller: BoardCaller,
  parameters: Parameters<"board.task.delegate.preview">,
) {
  const { create, task } = yield* requireCreatable(
    services,
    caller,
    parameters,
  );
  const validUntil = yield* previewDeadline;
  const inputDigest = delegateDigest(caller.actorId, parameters, create);
  return {
    ...parameters,
    claimBinding: "session",
    goal: goalDraftOf(task),
    inputDigest,
    method: "board.task.delegate.preview",
    proof: services.previewProofs.seal(
      previewProofBinding(inputDigest, validUntil),
    ),
    validUntil,
    workspaceId: task.workspaceId,
  } satisfies BoardTaskDelegatePreviewResult;
});

/** A new confirmation carries what this Node's preview minted for the same request, within its expiry. */
const requireMinted = Effect.fn("Board.requireDelegationPreview")(function* (
  services: DelegateServices,
  parameters: Parameters<"board.task.delegate.confirm">,
  digest: string,
) {
  const { inputDigest, proof, validUntil } = parameters;
  const minted =
    inputDigest === digest &&
    services.previewProofs.matches(
      previewProofBinding(inputDigest, validUntil),
      proof,
    );
  if (!minted || (yield* Clock.currentTimeMillis) >= Date.parse(validUntil))
    return yield* Effect.fail(
      makeNodeRuntimeError(
        "storage_conflict",
        "The delegation confirmation no longer matches its preview or has expired.",
      ),
    );
});

/** Records the claim for the created Session; when the claim loses its race, stops that Session, so none runs without its task. */
const claimOrStop = (
  services: DelegateServices,
  caller: BoardCaller,
  input: {
    readonly request: ConfirmRequest;
    readonly session: { readonly id: string; readonly role?: string };
  },
) => {
  const { request, session } = input;
  return services.board
    .transact(caller, (context) =>
      recordDelegation(context, request, {
        agent: session.role ?? "worker",
        id: session.id,
      }),
    )
    .pipe(
      Effect.tapError(() =>
        services.sessions
          .stop(
            {
              commandId: `${request.parameters.commandId}.stop`,
              sessionId: session.id,
            },
            caller.actorId,
          )
          .pipe(Effect.ignore),
      ),
    );
};

/** Creates the Session the preview sealed, then claims the task for it. A recorded command answers as it first did. */
const confirmOf = Effect.fn("Board.confirmDelegation")(function* (
  services: DelegateServices,
  caller: BoardCaller,
  request: ConfirmRequest,
) {
  const recorded = yield* services.board.inspect(caller, (context) =>
    recordedDelegation(context, request),
  );
  if (recorded !== undefined) return recorded;
  const { parameters } = request;
  const { create } = yield* requireCreatable(services, caller, parameters);
  yield* requireMinted(
    services,
    parameters,
    delegateDigest(caller.actorId, parameters, create),
  );
  const session = yield* services.sessions.create(create, caller.actorId);
  return yield* claimOrStop(services, caller, { request, session });
});

/**
 * A person's delegation of a board task to a new Session (TASK-FLOW-1):
 * the preview drafts the goal and seals the request; the confirmation
 * creates the Session with that goal and claims the task for it.
 */
export const executeDelegateRequest = (
  services: DelegateServices,
  caller: BoardCaller,
  request: BoardDelegateRequest,
): Effect.Effect<
  BoardTaskDelegateConfirmResult | BoardTaskDelegatePreviewResult,
  NodeRuntimeError
> =>
  request.method === "board.task.delegate.preview"
    ? previewOf(services, caller, request.parameters)
    : confirmOf(services, caller, request);
