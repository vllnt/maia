import {
  type BoardTask,
  boardTaskCancelResultSchema,
  type BoardTaskClaimParameters,
  boardTaskClaimResultSchema,
  boardTaskCompleteResultSchema,
  type BoardTaskCreateParameters,
  boardTaskCreateResultSchema,
  boardTaskFailResultSchema,
  type BoardTaskListParameters,
  boardTaskListResultSchema,
  boardTaskReleaseResultSchema,
  boardTaskRenewResultSchema,
  boardTaskReopenResultSchema,
  type BoardTaskShowParameters,
  boardTaskShowResultSchema,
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

const parseCreate = (value: unknown, input: BoardTaskCreateParameters) => {
  const result = boardTaskCreateResultSchema.parse(value);
  requireMatch(
    result.commandId === input.commandId &&
      result.task.workspaceId === input.workspaceId &&
      result.task.path === input.path &&
      result.task.text === input.text,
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

const parseList = (value: unknown, input: BoardTaskListParameters) => {
  const result = boardTaskListResultSchema.parse(value);
  requireMatch(
    result.items.length <= (input.limit ?? result.items.length) &&
      result.items.every(
        (task) =>
          task.workspaceId === input.workspaceId &&
          (input.state === undefined || task.state === input.state) &&
          (input.path === undefined || underPath(task.path, input.path)),
      ),
  );
  return result;
};

const parseShow = (value: unknown, input: BoardTaskShowParameters) => {
  const result = boardTaskShowResultSchema.parse(value);
  requireMatch(result.task.id === input.taskId);
  return result;
};

type BoardMutations = Omit<BoardClient, "listBoardTasks" | "showBoardTask">;

/** The changes that post and claim a task. */
const makeClaimMutations = <TError>(
  request: LocalNodeEffectRequester<TError>,
): EffectClient<
  Pick<BoardMutations, "claimBoardTask" | "createBoardTask">,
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

/** Board tasks: a change with an unknown outcome reports `outcome_unknown`. */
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
    listBoardTasks: (parameters, options) =>
      request(
        { method: "board.task.list", parameters },
        { parse: (value) => parseList(value, parameters) },
        options,
      ),
    showBoardTask: (parameters, options) =>
      request(
        { method: "board.task.show", parameters },
        { parse: (value) => parseShow(value, parameters) },
        options,
      ),
  };
};
