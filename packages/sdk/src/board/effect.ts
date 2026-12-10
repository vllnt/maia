import {
  type BoardActor,
  type BoardMessagePostParameters,
  boardMessagePostResultSchema,
  type BoardMessageReplyParameters,
  boardMessageReplyResultSchema,
  type BoardPathReadParameters,
  boardPathReadResultSchema,
  type BoardTask,
  type BoardTaskAssignParameters,
  boardTaskAssignResultSchema,
  boardTaskCancelResultSchema,
  type BoardTaskClaimParameters,
  boardTaskClaimResultSchema,
  boardTaskCompleteResultSchema,
  type BoardTaskCreateParameters,
  boardTaskCreateResultSchema,
  type BoardTaskDelegateConfirmParameters,
  boardTaskDelegateConfirmResultSchema,
  type BoardTaskDelegatePreviewParameters,
  boardTaskDelegatePreviewResultSchema,
  boardTaskFailResultSchema,
  type BoardTaskListParameters,
  boardTaskListResultSchema,
  type BoardTaskNeedsReplaceParameters,
  boardTaskNeedsReplaceResultSchema,
  type BoardTaskPlanParameters,
  boardTaskPlanResultSchema,
  type BoardTaskPromoteParameters,
  boardTaskPromoteResultSchema,
  boardTaskReleaseResultSchema,
  boardTaskRenewResultSchema,
  boardTaskReopenResultSchema,
  type BoardTaskShowParameters,
  boardTaskShowResultSchema,
  type BoardTaskSummary,
  type BoardTaskUpdateParameters,
  boardTaskUpdateResultSchema,
  type BoardThreadShowParameters,
  boardThreadShowResultSchema,
} from "@maiaos/protocol";

import {
  type EffectClient,
  type LocalNodeEffectRequester,
  verifiedMutation,
} from "../request/effect.js";
import { MaiaClientError } from "../request/index.js";

import type { BoardClient } from "./board.js";

const requireMatch = (matches: boolean): void => {
  if (!matches)
    throw new MaiaClientError(
      "invalid_response",
      "The board response did not match the request.",
    );
};

/** A change lands one revision past the revision the request expected. */
const nextRevision = (task: BoardTask, expected: string): boolean =>
  BigInt(task.revision) === BigInt(expected) + 1n;

const underPath = (path: string, prefix: string): boolean =>
  path === prefix || path.startsWith(`${prefix}/`);

/** The same task ids in the same order; none given reads as none. */
const sameNeeds = (
  got: readonly string[] | undefined,
  wanted: readonly string[] | undefined,
): boolean => (got ?? []).join("\n") === (wanted ?? []).join("\n");

/**
 * A replay reads the root message's current text, which a later update may
 * have changed; the first answer carries the text the request wrote.
 */
const textMatches = (
  result: { readonly delivery: string; readonly task: BoardTask },
  text: string | undefined,
): boolean =>
  result.delivery === "duplicate" ||
  (text ?? result.task.text) === result.task.text;

const parseCreate = (value: unknown, input: BoardTaskCreateParameters) => {
  const result = boardTaskCreateResultSchema.parse(value);
  requireMatch(
    result.commandId === input.commandId &&
      result.task.workspaceId === input.workspaceId &&
      result.task.path === input.path &&
      textMatches(result, input.text) &&
      result.task.priority === (input.priority ?? "normal") &&
      (input.triage !== true || result.task.state === "triage") &&
      sameNeeds(result.task.needs, input.needs),
  );
  return result;
};

/** Every planned task, in plan order, at the path the plan gave it. */
const parsePlan = (value: unknown, input: BoardTaskPlanParameters) => {
  const result = boardTaskPlanResultSchema.parse(value);
  requireMatch(
    result.commandId === input.commandId &&
      result.tasks.length === input.tasks.length &&
      result.tasks.every(
        (task, index) =>
          task.key === input.tasks[index]?.key &&
          task.path === input.tasks[index].path,
      ),
  );
  return result;
};

const claimedAs = (task: BoardTask, agent: string | undefined): boolean => {
  const claimant = task.claim?.claimant;
  return (
    claimant !== undefined &&
    (agent === undefined ||
      (claimant.kind === "session" && claimant.agent === agent))
  );
};

const parseClaim = (value: unknown, input: BoardTaskClaimParameters) => {
  const result = boardTaskClaimResultSchema.parse(value);
  const { commandId, task } = result;
  const target =
    input.taskId === undefined
      ? task.workspaceId === input.workspaceId &&
        underPath(task.path, input.path ?? "")
      : task.id === input.taskId &&
        nextRevision(task, input.expectedRevision ?? "0");
  requireMatch(
    commandId === input.commandId && target && claimedAs(task, input.as),
  );
  return result;
};

type TaskChange = {
  readonly commandId: string;
  readonly expectedRevision: string;
  readonly taskId: string;
};

/** Each settle, cancel and reopen names its task and lands one revision on. */
const parseChange =
  <
    TResult extends { readonly commandId: string; readonly task: BoardTask },
  >(schema: {
    readonly parse: (value: unknown) => TResult;
  }) =>
  (value: unknown, input: TaskChange): TResult => {
    const result = schema.parse(value);
    requireMatch(
      result.commandId === input.commandId &&
        result.task.id === input.taskId &&
        nextRevision(result.task, input.expectedRevision),
    );
    return result;
  };

const parseRenew = parseChange(boardTaskRenewResultSchema);
const parseRelease = parseChange(boardTaskReleaseResultSchema);
const parseComplete = parseChange(boardTaskCompleteResultSchema);
const parseFail = parseChange(boardTaskFailResultSchema);
const parseCancel = parseChange(boardTaskCancelResultSchema);
const parseReopen = parseChange(boardTaskReopenResultSchema);

/** The task lands one revision on, kept for the Agent or person the request named, or for none with `pool`. */
const parseAssign = (value: unknown, input: BoardTaskAssignParameters) => {
  const result = parseChange(boardTaskAssignResultSchema)(value, input);
  requireMatch(
    result.task.assignee === input.assignee &&
      result.task.personAssignee === input.personAssignee,
  );
  return result;
};

/** An accepted task lands in the backlog: ready, or waiting on a need. */
const movedTo = (
  state: BoardTaskUpdateParameters["state"],
  landed: string,
): boolean =>
  state === "accepted"
    ? landed === "ready" || landed === "waiting"
    : (state ?? landed) === landed;

/** The task lands one revision on, with each field and the state the request named. */
const parseUpdate = (value: unknown, input: BoardTaskUpdateParameters) => {
  const result = parseChange(boardTaskUpdateResultSchema)(value, input);
  const { path, priority, state } = result.task;
  requireMatch(
    (input.path ?? path) === path &&
      (input.priority ?? priority) === priority &&
      textMatches(result, input.text) &&
      movedTo(input.state, state),
  );
  return result;
};

/** The thread itself is the task now, at its first revision, waiting on what the request named. */
const parsePromote = (value: unknown, input: BoardTaskPromoteParameters) => {
  const result = boardTaskPromoteResultSchema.parse(value);
  requireMatch(
    result.commandId === input.commandId &&
      result.task.id === input.threadId &&
      result.task.workspaceId === input.workspaceId &&
      sameNeeds(result.task.needs, input.needs),
  );
  return result;
};

/** The task lands one revision on, waiting on the tasks the request named and no other. */
const parseNeedsReplace = (
  value: unknown,
  input: BoardTaskNeedsReplaceParameters,
) => {
  const result = parseChange(boardTaskNeedsReplaceResultSchema)(value, input);
  requireMatch(sameNeeds(result.task.needs, input.needs));
  return result;
};

/** A held task's claim names a Session, the one the filter named when it named one. */
const heldBy = (
  task: BoardTaskSummary,
  { projectId, sessionId }: BoardTaskListParameters,
): boolean => {
  if (projectId === undefined && sessionId === undefined) return true;
  const claimant = task.claim?.claimant;
  return (
    claimant?.kind === "session" &&
    claimant.sessionId !== undefined &&
    (sessionId === undefined || claimant.sessionId === sessionId)
  );
};

const parseList = (value: unknown, input: BoardTaskListParameters) => {
  const result = boardTaskListResultSchema.parse(value);
  requireMatch(
    result.items.length <= (input.limit ?? result.items.length) &&
      result.items.every(
        (task) =>
          (input.workspaceId === undefined ||
            task.workspaceId === input.workspaceId) &&
          (input.state === undefined || task.state === input.state) &&
          (input.path === undefined || underPath(task.path, input.path)) &&
          heldBy(task, input),
      ),
  );
  return result;
};

const parseShow = (value: unknown, input: BoardTaskShowParameters) => {
  const result = boardTaskShowResultSchema.parse(value);
  requireMatch(
    result.task.id === input.taskId &&
      result.messages.length <= (input.limit ?? result.messages.length),
  );
  return result;
};

/** The agent a request named acted: `<agent> via <principal>`, or anyone when it named none. */
const actedAs = (
  actor: BoardActor | undefined,
  agent: string | undefined,
): boolean =>
  agent === undefined || (actor?.kind === "session" && actor.agent === agent);

const parsePost = (value: unknown, input: BoardMessagePostParameters) => {
  const result = boardMessagePostResultSchema.parse(value);
  requireMatch(
    result.commandId === input.commandId &&
      result.thread.path === input.path &&
      result.message.text === input.text &&
      actedAs(result.message.author, input.as),
  );
  return result;
};

const parseReply = (value: unknown, input: BoardMessageReplyParameters) => {
  const result = boardMessageReplyResultSchema.parse(value);
  requireMatch(
    result.commandId === input.commandId &&
      result.message.threadId === input.threadId &&
      result.message.text === input.text &&
      actedAs(result.message.author, input.as),
  );
  return result;
};

const parseReadPath = (value: unknown, input: BoardPathReadParameters) => {
  const result = boardPathReadResultSchema.parse(value);
  requireMatch(
    result.items.length <= (input.limit ?? result.items.length) &&
      actedAs(result.actor, input.as) &&
      result.items.every(
        (thread) =>
          thread.workspaceId === input.workspaceId &&
          underPath(thread.path, input.path),
      ),
  );
  return result;
};

const parseShowThread = (value: unknown, input: BoardThreadShowParameters) => {
  const result = boardThreadShowResultSchema.parse(value);
  requireMatch(
    result.thread.id === input.threadId &&
      result.messages.length <= (input.limit ?? result.messages.length) &&
      actedAs(result.actor, input.as),
  );
  return result;
};

type BoardMutations = Omit<
  BoardClient,
  | "listBoardTasks"
  | "postBoardMessage"
  | "previewDelegateBoardTask"
  | "readBoardPath"
  | "replyToBoardMessage"
  | "showBoardTask"
  | "showBoardThread"
>;

/** The changes that post a thread and reply to one. */
const makeMessageMutations = <TError>(
  request: LocalNodeEffectRequester<TError>,
): EffectClient<
  Pick<BoardClient, "postBoardMessage" | "replyToBoardMessage">,
  TError
> => ({
  postBoardMessage: (parameters, options) =>
    request(
      { method: "board.message.post", parameters },
      { parse: (value) => parsePost(value, parameters) },
      options,
    ),
  replyToBoardMessage: (parameters, options) =>
    request(
      { method: "board.message.reply", parameters },
      { parse: (value) => parseReply(value, parameters) },
      options,
    ),
});

/** The reads of a path and of one thread. */
const makeMessageReads = <TError>(
  request: LocalNodeEffectRequester<TError>,
): EffectClient<
  Pick<BoardClient, "readBoardPath" | "showBoardThread">,
  TError
> => ({
  readBoardPath: (parameters, options) =>
    request(
      { method: "board.path.read", parameters },
      { parse: (value) => parseReadPath(value, parameters) },
      options,
    ),
  showBoardThread: (parameters, options) =>
    request(
      { method: "board.thread.show", parameters },
      { parse: (value) => parseShowThread(value, parameters) },
      options,
    ),
});

/** The changes that post, plan and claim tasks. */
const makeClaimMutations = <TError>(
  request: LocalNodeEffectRequester<TError>,
): EffectClient<
  Pick<BoardMutations, "claimBoardTask" | "createBoardTask" | "planBoardTasks">,
  TError
> => ({
  claimBoardTask: (parameters, options) =>
    request(
      { method: "board.task.claim", parameters },
      { parse: (value) => parseClaim(value, parameters) },
      options,
    ),
  createBoardTask: (parameters, options) =>
    request(
      { method: "board.task.create", parameters },
      { parse: (value) => parseCreate(value, parameters) },
      options,
    ),
  planBoardTasks: (parameters, options) =>
    request(
      { method: "board.task.plan", parameters },
      { parse: (value) => parsePlan(value, parameters) },
      options,
    ),
});

/** The changes a claim's holder makes with its token. */
const makeHeldMutations = <TError>(
  request: LocalNodeEffectRequester<TError>,
): EffectClient<
  Pick<
    BoardMutations,
    | "completeBoardTask"
    | "failBoardTask"
    | "releaseBoardTask"
    | "renewBoardTask"
  >,
  TError
> => ({
  completeBoardTask: (parameters, options) =>
    request(
      { method: "board.task.complete", parameters },
      { parse: (value) => parseComplete(value, parameters) },
      options,
    ),
  failBoardTask: (parameters, options) =>
    request(
      { method: "board.task.fail", parameters },
      { parse: (value) => parseFail(value, parameters) },
      options,
    ),
  ...makeHandBackMutations(request),
});

/** The changes that give a claim back or keep it. */
const makeHandBackMutations = <TError>(
  request: LocalNodeEffectRequester<TError>,
): EffectClient<
  Pick<BoardMutations, "releaseBoardTask" | "renewBoardTask">,
  TError
> => ({
  releaseBoardTask: (parameters, options) =>
    request(
      { method: "board.task.release", parameters },
      { parse: (value) => parseRelease(value, parameters) },
      options,
    ),
  renewBoardTask: (parameters, options) =>
    request(
      { method: "board.task.renew", parameters },
      { parse: (value) => parseRenew(value, parameters) },
      options,
    ),
});

/** The changes anyone with the task's revision makes: cancel and reopen. */
const makeLifecycleMutations = <TError>(
  request: LocalNodeEffectRequester<TError>,
): EffectClient<
  Pick<BoardMutations, "cancelBoardTask" | "reopenBoardTask">,
  TError
> => ({
  cancelBoardTask: (parameters, options) =>
    request(
      { method: "board.task.cancel", parameters },
      { parse: (value) => parseCancel(value, parameters) },
      options,
    ),
  reopenBoardTask: (parameters, options) =>
    request(
      { method: "board.task.reopen", parameters },
      { parse: (value) => parseReopen(value, parameters) },
      options,
    ),
});

/** A person's update of a task's content, priority or state. */
const makeUpdateMutation = <TError>(
  request: LocalNodeEffectRequester<TError>,
): EffectClient<Pick<BoardMutations, "updateBoardTask">, TError> => ({
  updateBoardTask: (parameters, options) =>
    request(
      { method: "board.task.update", parameters },
      { parse: (value) => parseUpdate(value, parameters) },
      options,
    ),
});

/** The preview names the task and the revision the request named, with the Session-bound claim. */
const parseDelegatePreview = (
  value: unknown,
  input: BoardTaskDelegatePreviewParameters,
) => {
  const result = boardTaskDelegatePreviewResultSchema.parse(value);
  requireMatch(
    result.commandId === input.commandId &&
      result.taskId === input.taskId &&
      result.expectedRevision === input.expectedRevision,
  );
  return result;
};

/** The task lands claimed for the new Session one revision on; a replay answers as the first confirmation did. */
const parseDelegateConfirm = (
  value: unknown,
  input: BoardTaskDelegateConfirmParameters,
) => {
  const result = boardTaskDelegateConfirmResultSchema.parse(value);
  requireMatch(
    result.commandId === input.commandId &&
      result.task.id === input.taskId &&
      nextRevision(result.task, input.expectedRevision) &&
      result.task.claim?.claimant.kind === "session" &&
      result.task.claim.claimant.sessionId === result.sessionId,
  );
  return result;
};

/** A person's delegation of a task to a new Session, from the preview they confirm. */
const makeDelegateMutation = <TError>(
  request: LocalNodeEffectRequester<TError>,
): EffectClient<Pick<BoardMutations, "confirmDelegateBoardTask">, TError> => ({
  confirmDelegateBoardTask: (parameters, options) =>
    request(
      { method: "board.task.delegate.confirm", parameters },
      { parse: (value) => parseDelegateConfirm(value, parameters) },
      options,
    ),
});

/** The task reads: list, show and the preview of a delegation. */
const makeTaskReads = <TError>(
  request: LocalNodeEffectRequester<TError>,
): EffectClient<
  Pick<
    BoardClient,
    "listBoardTasks" | "previewDelegateBoardTask" | "showBoardTask"
  >,
  TError
> => ({
  listBoardTasks: (parameters, options) =>
    request(
      { method: "board.task.list", parameters },
      { parse: (value) => parseList(value, parameters) },
      options,
    ),
  previewDelegateBoardTask: (parameters, options) =>
    request(
      { method: "board.task.delegate.preview", parameters },
      { parse: (value) => parseDelegatePreview(value, parameters) },
      options,
    ),
  showBoardTask: (parameters, options) =>
    request(
      { method: "board.task.show", parameters },
      { parse: (value) => parseShow(value, parameters) },
      options,
    ),
});

/** The owner's changes: assign, promote a thread and replace needs. */
const makeManageMutations = <TError>(
  request: LocalNodeEffectRequester<TError>,
): EffectClient<
  Pick<
    BoardMutations,
    "assignBoardTask" | "promoteBoardThread" | "replaceBoardTaskNeeds"
  >,
  TError
> => ({
  assignBoardTask: (parameters, options) =>
    request(
      { method: "board.task.assign", parameters },
      { parse: (value) => parseAssign(value, parameters) },
      options,
    ),
  promoteBoardThread: (parameters, options) =>
    request(
      { method: "board.task.promote", parameters },
      { parse: (value) => parsePromote(value, parameters) },
      options,
    ),
  replaceBoardTaskNeeds: (parameters, options) =>
    request(
      { method: "board.task.needs.replace", parameters },
      { parse: (value) => parseNeedsReplace(value, parameters) },
      options,
    ),
});

/** Board tasks and messages: a change with an unknown outcome reports `outcome_unknown`. */
export const makeBoardOperations = <TError>(
  request: LocalNodeEffectRequester<TError>,
): EffectClient<BoardClient, MaiaClientError | TError> => {
  const verified: LocalNodeEffectRequester<MaiaClientError | TError> = (
    payload,
    output,
    options,
  ) => verifiedMutation(request(payload, output, options), options);
  return {
    ...makeClaimMutations(verified),
    ...makeHeldMutations(verified),
    ...makeLifecycleMutations(verified),
    ...makeManageMutations(verified),
    ...makeUpdateMutation(verified),
    ...makeDelegateMutation(verified),
    ...makeMessageMutations(verified),
    ...makeMessageReads(request),
    ...makeTaskReads(request),
  };
};
