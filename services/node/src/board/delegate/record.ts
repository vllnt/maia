import {
  BOARD_TASK_AGGREGATE_TYPE,
  type BoardActor,
  type BoardTask,
  type BoardTaskDelegateConfirmResult,
  boardTaskDelegateConfirmResultSchema,
} from "@maiaos/protocol";
import { Schema } from "effect";

import { commandReceiptFromPersisted } from "../../command-receipt/storage/index.js";
import { makeNodeRuntimeError } from "../../runtime/errors/index.js";
import {
  commitCommandInCurrentTransaction,
  findPersistedCommand,
  type PersistedCommandResult,
} from "../../storage/journal/index.js";
import { inImmediateTransaction } from "../../storage/transaction/index.js";
import {
  appendActivity,
  boardCommandIdentity,
  type BoardDelegateRequest,
  type BoardWriteContext,
  type Context,
  readTaskBody,
  requireBoardTask,
  requireRevision,
  requireState,
  reread,
  titleOf,
  writeClaim,
} from "../index.js";

import { appendLinkReply } from "./signals.js";

type ConfirmRequest = Extract<
  BoardDelegateRequest,
  { readonly method: "board.task.delegate.confirm" }
>;

type CreatedSession = { readonly agent: string; readonly id: string };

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

const storedSchema = Schema.fromJsonString(
  Schema.Struct({ sessionId: Schema.String, task: Schema.Unknown }),
);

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
  const { commandId } = request.parameters;
  const { sessionId, task } = Schema.decodeUnknownSync(storedSchema)(
    persisted.resultJson,
  );
  const body = readTaskBody(context.database, persisted.targetId);
  return boardTaskDelegateConfirmResultSchema.parse({
    commandId,
    delivery: persisted.duplicate ? "duplicate" : "new",
    method: request.method,
    receipt: commandReceiptFromPersisted(commandId, persisted),
    sessionId,
    task: {
      ...(typeof task === "object" ? task : {}),
      ...body,
      title: titleOf(body.text),
    },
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

/** The thread's reply that links the Session, and the `delegated` activity entry. */
const noteDelegation = (
  context: Context,
  input: {
    readonly claimed: BoardTask;
    readonly commandId: string;
    readonly sessionId: string;
  },
): void => {
  const { claimed, commandId, sessionId } = input;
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
 * The claim for the created Session, held until it ends, with a reply that
 * links the Session and a `delegated` activity entry. Its token goes to no
 * one: the Node settles the task from the Session's pull request and goal.
 */
const claimForSession = (
  context: Context,
  task: BoardTask,
  input: { readonly commandId: string; readonly session: CreatedSession },
): { readonly claimant: BoardActor; readonly claimed: BoardTask } => {
  const { commandId, session } = input;
  const claimant: BoardActor = {
    agent: session.agent,
    kind: "session",
    sessionId: session.id,
    via: context.caller.principal,
  };
  writeClaim(context, requireBoardTask(context, task.id), {
    claimant,
    leaseExpiresAt: "",
    sessionId: session.id,
    token: context.mint.token(),
  });
  const claimed = reread(context, task.id);
  noteDelegation(context, { claimed, commandId, sessionId: session.id });
  return { claimant, claimed };
};

/** The confirmation's receipt and `board.task.delegated` event, answered as a replay reads it. */
const commitDelegation = (
  context: Context,
  request: ConfirmRequest,
  input: ReturnType<typeof claimForSession> & { readonly sessionId: string },
): BoardTaskDelegateConfirmResult => {
  const { claimant, claimed, sessionId } = input;
  const { labels: _labels, text: _text, ...kept } = claimed;
  const persisted = commitCommandInCurrentTransaction(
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
  return answerOf(context, request, persisted);
};

/**
 * In one transaction, at the revision the person read: the task's claim for
 * the new Session, its reply and activity entry, and the confirmation's
 * receipt. A command already recorded answers as it first did.
 */
export const recordDelegation = (
  context: BoardWriteContext,
  request: ConfirmRequest,
  session: CreatedSession,
): BoardTaskDelegateConfirmResult =>
  inImmediateTransaction(context.database, () => {
    const atLock = { ...context, now: context.sampleNow() };
    const recorded = recordedDelegation(atLock, request);
    if (recorded !== undefined) return recorded;
    const task = requireDelegable(atLock, request.parameters);
    const { commandId } = request.parameters;
    const claim = claimForSession(atLock, task, { commandId, session });
    return commitDelegation(atLock, request, {
      ...claim,
      sessionId: session.id,
    });
  });
