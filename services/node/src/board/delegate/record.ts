import {
  BOARD_TASK_AGGREGATE_TYPE,
  type BoardActor,
  type BoardTask,
  type BoardTaskDelegateConfirmResult,
  boardTaskDelegateConfirmResultSchema,
} from "@maiaos/protocol";

import { makeNodeRuntimeError } from "../../runtime/errors/index.js";
import {
  commitCommandInCurrentTransaction,
  findPersistedCommand,
  type PersistedCommandResult,
} from "../../storage/journal/index.js";
import {
  appendActivity,
  boardCommandIdentity,
  type BoardDelegateRequest,
  type Context,
  recordedAnswer,
  requireBoardTask,
  requireRevision,
  requireState,
  reread,
  writeClaim,
} from "../index.js";

import { appendLinkReply } from "./signals.js";

type ConfirmRequest = Extract<
  BoardDelegateRequest,
  { readonly method: "board.task.delegate.confirm" }
>;

/** Intake, the backlog and a hold for a person: the states a person delegates a task from. */
const DELEGABLE = ["triage", "ready", "blocked"] as const;

/** Refuses a task kept for an Agent, or for a person other than the caller. */
const requireUnkept = (
  context: Context,
  row: ReturnType<typeof requireBoardTask>,
): void => {
  if (row.assignee !== null)
    throw makeNodeRuntimeError(
      "board_task_assigned",
      `The task is kept for the Agent ${row.assignee}; return it to the pool before you delegate it.`,
    );
  if (
    row.personAssignee !== null &&
    row.personAssignee !== context.caller.principal.id
  )
    throw makeNodeRuntimeError(
      "board_task_assigned",
      "The task is kept for another person; only that person delegates it.",
    );
};

/**
 * The task a person may hand to a new Session now: at the revision they
 * read, held by no live claim, and kept for no Agent. A task kept for the
 * person goes to that person alone; an Agent's task wakes that Agent.
 */
export const requireDelegable = (
  context: Context,
  {
    expectedRevision,
    taskId,
  }: { readonly expectedRevision: string; readonly taskId: string },
): BoardTask => {
  if (context.caller.session !== undefined)
    throw makeNodeRuntimeError(
      "role_denied",
      "A Session never delegates a task; a person does.",
    );
  const row = requireBoardTask(context, taskId);
  requireRevision(row, expectedRevision);
  requireState(row, DELEGABLE, "a delegation");
  requireUnkept(context, row);
  return reread(context, taskId);
};

/** The recorded answer, with the task's text and labels read back from its root message. */
const answerOf = (
  context: Context,
  request: ConfirmRequest,
  persisted: PersistedCommandResult,
): BoardTaskDelegateConfirmResult => {
  if (persisted.method !== request.method)
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The command identifier was already used for another request.",
    );
  const { stored, ...recorded } = recordedAnswer(
    context,
    request.parameters.commandId,
    persisted,
  );
  return boardTaskDelegateConfirmResultSchema.parse({
    ...recorded,
    method: request.method,
    sessionId: stored.sessionId,
  });
};

/** A delegation this command already recorded, read back; none for a new command. */
export const recordedDelegation = (
  context: Context,
  request: ConfirmRequest,
): BoardTaskDelegateConfirmResult | undefined => {
  const persisted = findPersistedCommand(
    context.database,
    boardCommandIdentity(context.caller, request),
  );
  return persisted === undefined
    ? undefined
    : answerOf(context, request, persisted);
};

/**
 * The claim for the new Session, held until it ends, with a reply that
 * links the Session and a `delegated` activity entry. Its token goes to no
 * one: the Node settles the task from the Session's pull request and goal.
 */
const claimForSession = (
  context: Context,
  task: BoardTask,
  input: { readonly commandId: string; readonly sessionId: string },
): { readonly claimant: BoardActor; readonly claimed: BoardTask } => {
  const { sessionId } = input;
  const claimant: BoardActor = {
    agent: "worker",
    kind: "session",
    sessionId,
    via: context.caller.principal,
  };
  writeClaim(context, requireBoardTask(context, task.id), {
    claimant,
    leaseExpiresAt: "",
    sessionId,
    token: context.mint.token(),
  });
  const claimed = reread(context, task.id);
  noteDelegation(context, claimed, input);
  return { claimant, claimed };
};

/** The thread's reply that links the Session, and the `delegated` activity entry. */
const noteDelegation = (
  context: Context,
  claimed: BoardTask,
  {
    commandId,
    sessionId,
  }: { readonly commandId: string; readonly sessionId: string },
): void => {
  appendLinkReply(context.database, {
    at: context.now,
    author: context.caller.principal,
    key: commandId,
    link: { kind: "session", target: sessionId },
    taskId: claimed.id,
    text: `Delegated to Session ${sessionId}.`,
  });
  appendActivity(context.database, {
    actor: context.caller.principal,
    at: context.now,
    commandId,
    kind: "delegated",
    origin: "maia",
    revision: claimed.revision,
    taskId: claimed.id,
  });
};

/**
 * In the new Session's create transaction, at the revision the person
 * read: the task's claim for that Session, its reply and activity entry,
 * and the confirmation's receipt and `board.task.delegated` event. A task
 * that moved since throws, and the Session is never created.
 */
export const recordDelegation = (
  context: Context,
  request: ConfirmRequest,
  sessionId: string,
): void => {
  const task = requireDelegable(context, request.parameters);
  const { commandId } = request.parameters;
  const { claimant, claimed } = claimForSession(context, task, {
    commandId,
    sessionId,
  });
  commitDelegation(context, request, { claimant, claimed, sessionId });
};

/** The confirmation's receipt and `board.task.delegated` event, in the open transaction. */
const commitDelegation = (
  context: Context,
  request: ConfirmRequest,
  input: ReturnType<typeof claimForSession> & { readonly sessionId: string },
): void => {
  const { claimant, claimed, sessionId } = input;
  const { labels: _labels, text: _text, ...kept } = claimed;
  commitCommandInCurrentTransaction(
    context.database,
    {
      ...boardCommandIdentity(context.caller, request),
      aggregateId: claimed.id,
      aggregateType: BOARD_TASK_AGGREGATE_TYPE,
      eventPayloadJson: JSON.stringify({
        claimant,
        revision: claimed.revision,
        sessionId,
        state: claimed.state,
        taskId: claimed.id,
      }),
      eventType: "board.task.delegated",
      resultJson: JSON.stringify({ sessionId, task: kept }),
      targetId: claimed.id,
      targetType: BOARD_TASK_AGGREGATE_TYPE,
    },
    context.now,
  );
};
