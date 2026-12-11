import {
  type BoardTask,
  type BoardTaskDelegateConfirmResult,
  type BoardTaskDelegatePreviewResult,
  hasControlCharacter,
  MAX_GOAL_TEXT_BYTES,
  MAX_SESSION_TITLE_LENGTH,
  type SessionCreateParameters,
  sessionCreateParametersSchema,
} from "@maiaos/protocol";
import { Effect } from "effect";

import { canonicalJson, hash } from "../../canonical-json/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import {
  previewDeadline,
  previewProofBinding,
  type PreviewProofs,
  requireMintedPreview,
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
 * The Node's Session create, as the confirming person `actorId`: a create
 * under a command ID, which a retry with that ID answers again as a
 * `duplicate`, whose
 * transaction runs `alongside` with the new Session and commits it with
 * the Session or not at all.
 */
export type DelegateSessions = {
  readonly create: (
    parameters: SessionCreateParameters,
    creator: {
      readonly actorId: string;
      readonly alongside: (
        session: { readonly id: string },
        recordedAt: string,
      ) => void;
    },
  ) => Effect.Effect<
    { readonly delivery: "duplicate" | "new"; readonly id: string },
    NodeRuntimeError
  >;
};

export type DelegateServices = {
  readonly board: BoardStore;
  readonly previewProofs: PreviewProofs;
  readonly sessions: DelegateSessions;
};

/** The task's title as a Session title: each control character a space, cut at whole characters within the bound in UTF-16 units. */
const sessionTitleOf = (title: string): string => {
  const segments = Array.from(
    new Intl.Segmenter().segment(title),
    ({ segment }) => (hasControlCharacter(segment) ? " " : segment),
  );
  const ends = segments.reduce<readonly number[]>(
    (kept, segment) => [...kept, (kept.at(-1) ?? 0) + segment.length],
    [],
  );
  return segments
    .slice(0, ends.filter((end) => end <= MAX_SESSION_TITLE_LENGTH).length)
    .join("")
    .trim();
};

/** Refuses a goal whose text, fenced and escaped, passes a goal's byte limit. */
const requireGoalWithinLimit = (create: SessionCreateParameters) =>
  Buffer.byteLength(create.goal?.text ?? "") > MAX_GOAL_TEXT_BYTES
    ? Effect.fail(
        makeNodeRuntimeError(
          "board_limit_exceeded",
          `The task's text, as its goal, passes ${String(MAX_GOAL_TEXT_BYTES)} UTF-8 bytes; shorten the task before you delegate it.`,
        ),
      )
    : Effect.void;

/** The `session.create` a delegation makes: a worker in the task's Workspace with the goal drafted from it, labelled with the task. */
const sessionCreateOf = (
  parameters: Parameters<"board.task.delegate.preview">,
  task: BoardTask,
  goal: BoardTaskDelegatePreviewResult["goal"],
): SessionCreateParameters => {
  const { commandId, connectionId, executor, model } = parameters;
  return {
    commandId: `${commandId}.session`,
    ...(connectionId === undefined ? {} : { connectionId }),
    ...(executor === undefined ? {} : { executor }),
    expectedRevision: "0",
    goal,
    labels: { task: task.id },
    ...(model === undefined ? {} : { model }),
    role: "worker",
    title: sessionTitleOf(task.title) || task.id,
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
      const goal = goalDraftOf(task);
      const create = sessionCreateOf(parameters, task, goal);
      return Effect.andThen(
        requireGoalWithinLimit(create),
        sessionCreateParametersSchema.safeParse(create).success
          ? Effect.succeed({ create, goal, task })
          : Effect.fail(
              makeNodeRuntimeError(
                "frame_invalid",
                "The executor and model do not form a Session the Node can create; name a Connection or an executor that takes them.",
              ),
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
  const { create, goal, task } = yield* requireCreatable(
    services,
    caller,
    parameters,
  );
  const validUntil = yield* previewDeadline;
  const inputDigest = delegateDigest(caller.actorId, parameters, create);
  return {
    ...parameters,
    claimBinding: "session",
    goal,
    inputDigest,
    method: "board.task.delegate.preview",
    proof: services.previewProofs.seal(
      previewProofBinding(inputDigest, validUntil),
    ),
    validUntil,
    workspaceId: task.workspaceId,
  } satisfies BoardTaskDelegatePreviewResult;
});

/** The Session the preview sealed, created with the task's claim in its transaction. */
const createClaimed = (
  services: DelegateServices,
  caller: BoardCaller,
  input: {
    readonly create: SessionCreateParameters;
    readonly request: ConfirmRequest;
  },
) =>
  services.sessions.create(input.create, {
    actorId: caller.actorId,
    alongside: (session, recordedAt) => {
      recordDelegation(
        services.board.contextAt(caller, recordedAt),
        input.request,
        session.id,
      );
    },
  });

/** The delegation's recorded answer, `new` when this call created its Session; a Session command ID used without one conflicts. */
const answered = (
  services: DelegateServices,
  caller: BoardCaller,
  {
    delivery,
    request,
  }: Pick<BoardTaskDelegateConfirmResult, "delivery"> & {
    readonly request: ConfirmRequest;
  },
) =>
  Effect.flatMap(
    services.board.inspect(caller, (context) =>
      recordedDelegation(context, request),
    ),
    (recorded) =>
      recorded === undefined
        ? Effect.fail(
            makeNodeRuntimeError(
              "storage_conflict",
              "The Session's command identifier was already used without this delegation; confirm with another command ID.",
            ),
          )
        : Effect.succeed({ ...recorded, delivery }),
  );

/**
 * Creates the Session the preview sealed with the task's claim in the same
 * transaction: a task that moved since refuses the create, so no Session
 * exists without its task. A recorded command answers as it first did.
 */
const confirmOf = Effect.fn("Board.confirmDelegation")(function* (
  services: DelegateServices,
  caller: BoardCaller,
  request: ConfirmRequest,
) {
  const replayed = yield* services.board.inspect(caller, (context) =>
    recordedDelegation(context, request),
  );
  if (replayed !== undefined) return replayed;
  const { parameters } = request;
  const { create } = yield* requireCreatable(services, caller, parameters);
  yield* requireMintedPreview(
    { database: { previewProofs: services.previewProofs } },
    {
      digest: delegateDigest(caller.actorId, parameters, create),
      operation: "delegation",
      parameters,
    },
  );
  const { delivery } = yield* createClaimed(services, caller, {
    create,
    request,
  });
  return yield* answered(services, caller, { delivery, request });
});

/**
 * A person's delegation of a board task to a new Session (TASK-FLOW-1):
 * the preview drafts the goal and seals the request; the confirmation
 * creates the Session with that goal and its claim on the task at once.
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
