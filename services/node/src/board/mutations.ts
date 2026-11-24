import {
  BOARD_TASK_AGGREGATE_TYPE,
  type BoardActor,
  boardMessageLimitRefusal,
  type BoardTask,
  boardTaskAssignResultSchema,
  boardTaskCancelResultSchema,
  boardTaskClaimResultSchema,
  boardTaskCompleteResultSchema,
  boardTaskCreateResultSchema,
  boardTaskFailResultSchema,
  boardTaskNeedsReplaceResultSchema,
  boardTaskPromoteResultSchema,
  boardTaskReleaseResultSchema,
  boardTaskRenewResultSchema,
  boardTaskReopenResultSchema,
  DEFAULT_BOARD_LEASE_SECONDS,
  DEFAULT_BOARD_LIMITS,
} from "@maiaos/protocol";
import { Predicate, Schema } from "effect";

import { commandReceiptFromPersisted } from "../command-receipt/storage/index.js";
import { makeNodeRuntimeError } from "../runtime/errors/index.js";
import {
  commitCommandInCurrentTransaction,
  findPersistedCommand,
  type PersistedCommandResult,
} from "../storage/journal/index.js";
import { inImmediateTransaction } from "../storage/transaction/index.js";

import {
  boardActorOf,
  type BoardCaller,
  boardCommandIdentity,
  type BoardMutationRequest,
  type BoardResult,
  type BoardTaskChangeRequest,
  claimTokenDigest,
} from "./contract.js";
import {
  insertNeeds,
  insertTask,
  readyDependents,
  requireNeededTasks,
  STATE_BY_NEEDS,
} from "./needs.js";
import {
  type BoardSource,
  decodeTaskRows,
  EFFECTIVE_STATE,
  LABELS_MATCH,
  makeLedgerStates,
  PATH_MATCH,
  projectTask,
  readTaskBody,
  readTaskRow,
  requireWorkspace,
  TASK_SELECT,
  type TaskRow,
} from "./records.js";

/** What mints a new task's ids and a claim's token; tests pass fixed ones. */
export type BoardMint = {
  readonly id: (prefix: string) => string;
  readonly token: () => string;
};

export type Context = BoardSource & {
  readonly caller: BoardCaller;
  readonly mint: BoardMint;
  readonly now: string;
};

type Request<TMethod extends BoardMutationRequest["method"]> = Extract<
  BoardMutationRequest,
  { readonly method: TMethod }
>;

const parseResult = (
  method: BoardTaskChangeRequest["method"],
  value: unknown,
): BoardResult => {
  switch (method) {
    case "board.task.assign":
      return boardTaskAssignResultSchema.parse(value);
    case "board.task.needs.replace":
      return boardTaskNeedsReplaceResultSchema.parse(value);
    case "board.task.promote":
      return boardTaskPromoteResultSchema.parse(value);
    case "board.task.cancel":
      return boardTaskCancelResultSchema.parse(value);
    case "board.task.claim":
      return boardTaskClaimResultSchema.parse(value);
    case "board.task.complete":
      return boardTaskCompleteResultSchema.parse(value);
    case "board.task.create":
      return boardTaskCreateResultSchema.parse(value);
    case "board.task.fail":
      return boardTaskFailResultSchema.parse(value);
    case "board.task.release":
      return boardTaskReleaseResultSchema.parse(value);
    case "board.task.renew":
      return boardTaskRenewResultSchema.parse(value);
    case "board.task.reopen":
      return boardTaskReopenResultSchema.parse(value);
  }
};

const decodeJson = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Unknown),
);

/** What one command answered: its receipt and, on a claim's first answer alone, the token. */
type Answer = {
  readonly claimToken?: string;
  readonly persisted: PersistedCommandResult;
};

/**
 * A claim's token goes out once, in the first answer, and no receipt holds
 * it: the Node refuses a retried claim with `claim_lost` rather than answer
 * with a claim its caller could not settle.
 */
const requireAnswerable = (
  request: BoardTaskChangeRequest,
  { claimToken, persisted }: Answer,
): void => {
  if (persisted.method !== request.method)
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The command identifier was already used for another request.",
    );
  if (request.method === "board.task.claim" && claimToken === undefined)
    throw makeNodeRuntimeError(
      "claim_lost",
      "This claim was recorded already, and its token went out once, in its first answer. A retry cannot return it; the task stays claimed until its lease ends.",
    );
};

/** The recorded answer, with the task's text and labels read back from its root message. */
const resultFromCommand = (
  context: Context,
  request: BoardTaskChangeRequest,
  answer: Answer,
): BoardResult => {
  requireAnswerable(request, answer);
  const { claimToken, persisted } = answer;
  const { commandId } = request.parameters;
  const stored = decodeJson(persisted.resultJson);
  const task =
    Predicate.isObject(stored) && Predicate.isObject(stored.task)
      ? stored.task
      : {};
  return parseResult(request.method, {
    ...(claimToken === undefined ? {} : { claimToken }),
    commandId,
    delivery: persisted.duplicate ? "duplicate" : "new",
    method: request.method,
    receipt: commandReceiptFromPersisted(commandId, persisted),
    task: { ...task, ...readTaskBody(context.database, persisted.targetId) },
  });
};

type CommitEntry = {
  readonly claimToken?: string;
  readonly event: Readonly<Record<string, unknown>>;
  readonly eventType: string;
  readonly task: BoardTask;
};

/** What a receipt keeps of the task: everything but its text and labels, which its root message holds, so every valid task fits. */
const recordedTask = ({
  labels: _labels,
  text: _text,
  ...task
}: BoardTask): Omit<BoardTask, "labels" | "text"> => task;

/** The event names the task, its revision and state; never a token or the text. */
const eventPayloadOf = ({ event, task }: CommitEntry): string =>
  JSON.stringify({
    ...event,
    revision: task.revision,
    state: task.state,
    taskId: task.id,
  });

/** Records the change's receipt and event in the open transaction. */
export const commit = (
  context: Context,
  request: BoardTaskChangeRequest,
  entry: CommitEntry,
): BoardResult =>
  resultFromCommand(context, request, {
    ...(entry.claimToken === undefined ? {} : { claimToken: entry.claimToken }),
    persisted: commitCommandInCurrentTransaction(
      context.database,
      {
        ...boardCommandIdentity(context.caller, request),
        aggregateId: entry.task.id,
        aggregateType: BOARD_TASK_AGGREGATE_TYPE,
        eventPayloadJson: eventPayloadOf(entry),
        eventType: entry.eventType,
        resultJson: JSON.stringify({ task: recordedTask(entry.task) }),
        targetId: entry.task.id,
        targetType: BOARD_TASK_AGGREGATE_TYPE,
      },
      context.now,
    ),
  });

export const reread = (context: Context, taskId: string): BoardTask =>
  projectTask(
    readTaskRow(context.database, { now: context.now, taskId }),
    makeLedgerStates(context.readLedgerRun),
  );

const scope = (context: Context) =>
  context.caller.session === undefined
    ? {}
    : { workspaceId: context.caller.session.workspaceId };

export const requireWorkspaceScope = (
  context: Context,
  workspaceId: string,
) => {
  if (
    context.caller.session !== undefined &&
    context.caller.session.workspaceId !== workspaceId
  )
    throw makeNodeRuntimeError(
      "role_denied",
      "A Session reaches its own Workspace's board only.",
    );
};

/** A board task, at `now`; a Run ledger task stays the ledger's. */
export const requireBoardTask = (context: Context, taskId: string): TaskRow => {
  const row = readTaskRow(context.database, {
    now: context.now,
    taskId,
    ...scope(context),
  });
  if (row.runId !== null || row.revision === null)
    throw makeNodeRuntimeError(
      "board_ledger_owned",
      "This task belongs to a Run ledger; change it with the run.ledger commands.",
    );
  return row;
};

export const requireRevision = (row: TaskRow, expected: string): void => {
  if (String(row.revision) !== expected)
    throw makeNodeRuntimeError(
      "board_revision_conflict",
      `The task revision is ${String(row.revision)}, not ${expected}; read the task again before another change.`,
    );
};

const effectiveState = (row: TaskRow): string =>
  row.lapsed === 1 ? "ready" : (row.state ?? "");

export const requireState = (
  row: TaskRow,
  allowed: readonly string[],
  change: string,
): void => {
  const state = effectiveState(row);
  if (!allowed.includes(state))
    throw makeNodeRuntimeError(
      "board_state_conflict",
      `The task is ${state}; ${change} needs ${allowed.join(" or ")}.`,
    );
};

/** A settle holds the live claim's token: a lapsed lease, an ended Session or another claim refuses it. */
const requireLiveClaim = (row: TaskRow, token: string): void => {
  if (
    effectiveState(row) !== "claimed" ||
    row.tokenDigest !== claimTokenDigest(token)
  )
    throw makeNodeRuntimeError(
      "claim_lost",
      "This claim no longer holds the task: its lease ended, its Session ended or another claim took it.",
    );
};

/** The columns one change sets, as SQL assignments and their named values. */
type TaskWrite = {
  readonly assignments: string;
  /** A column that may clear binds `''` or `-1` and reads it back through `NULLIF`. */
  readonly values: Readonly<Record<string, number | string>>;
};

/** One compare-and-set write on the task row; nothing else moved it in this transaction. */
export const writeTask = (
  context: Context,
  row: TaskRow,
  { assignments, values }: TaskWrite,
): void => {
  const changed = context.database
    .prepare(
      `UPDATE board_tasks AS t SET ${assignments}, revision = revision + 1,
         updated_at = :now
       WHERE thread_id = :taskId AND revision = :revision`,
    )
    .run({
      ...values,
      now: context.now,
      revision: row.revision ?? 0,
      taskId: row.id,
    });
  if (Number(changed.changes) !== 1)
    throw makeNodeRuntimeError(
      "board_revision_conflict",
      "The task changed before this change was recorded.",
    );
};

export const CLEAR_CLAIM = `claimant = NULL, claimant_session_id = NULL,
  claimant_session_ended = NULL, claim_token_digest = NULL,
  claimed_at = NULL, lease_expires_at = NULL`;

const leaseEnd = (now: string, seconds: number | undefined): string =>
  new Date(
    Date.parse(now) + (seconds ?? DEFAULT_BOARD_LEASE_SECONDS) * 1000,
  ).toISOString();

export const ensureBoard = (context: Context, workspaceId: string): string => {
  context.database
    .prepare(
      `INSERT INTO boards(board_id, workspace_id, created_at)
       SELECT ?, ?, ? WHERE NOT EXISTS (
         SELECT 1 FROM boards WHERE workspace_id = ?)`,
    )
    .run(context.mint.id("board"), workspaceId, context.now, workspaceId);
  const row = context.database
    .prepare("SELECT board_id AS boardId FROM boards WHERE workspace_id = ?")
    .get(workspaceId);
  return Schema.decodeUnknownSync(Schema.Struct({ boardId: Schema.String }))(
    row,
  ).boardId;
};

const actorJson = (actor: BoardActor): string => JSON.stringify(actor);

/** A message a task or a thread takes in is within the limits, or refused with the limit it passes; a plan names its task first. */
export const requireWithinLimits = (
  message: {
    readonly labels: readonly unknown[];
    readonly text: string;
  },
  named = "",
): void => {
  const refusal = boardMessageLimitRefusal(
    { ...message, links: [] },
    DEFAULT_BOARD_LIMITS,
  );
  if (refusal !== undefined)
    throw makeNodeRuntimeError("board_limit_exceeded", `${named}${refusal}`);
};

const INSERT_THREAD =
  "INSERT INTO board_threads(thread_id, board_id, path, created_at) VALUES (?, ?, ?, ?)";
const INSERT_MESSAGE = `INSERT INTO board_messages(message_id, thread_id, author, body, labels, created_at)
  VALUES (?, ?, ?, ?, ?, ?)`;

/** A message in a thread; a thread's root message takes the thread's id. */
export const insertMessage = (
  { database, now }: Context,
  message: {
    readonly author: BoardActor;
    readonly id: string;
    readonly labels: readonly unknown[];
    readonly text: string;
    readonly threadId: string;
  },
): void => {
  database
    .prepare(INSERT_MESSAGE)
    .run(
      message.id,
      message.threadId,
      actorJson(message.author),
      message.text,
      JSON.stringify(message.labels),
      now,
    );
};

/** A thread and its root message, which a post and a task both start from. */
export const insertThread = (
  context: Context,
  thread: {
    readonly author: BoardActor;
    readonly boardId: string;
    readonly labels: readonly unknown[];
    readonly path: string;
    readonly text: string;
    readonly threadId: string;
  },
): void => {
  const { author, boardId, labels, path, text, threadId } = thread;
  context.database
    .prepare(INSERT_THREAD)
    .run(threadId, boardId, path, context.now);
  insertMessage(context, { author, id: threadId, labels, text, threadId });
};

/** Whether the new task `taskId` starts ready: every task it needs, on this Workspace's board, has completed. */
const requireCreatable = (
  context: Context,
  {
    parameters,
    taskId,
  }: {
    readonly parameters: Request<"board.task.create">["parameters"];
    readonly taskId: string;
  },
): boolean => {
  const { labels = [], needs = [], text, workspaceId } = parameters;
  requireWorkspaceScope(context, workspaceId);
  requireWorkspace(context.database, workspaceId);
  requireWithinLimits({ labels, text });
  return requireNeededTasks(context.database, {
    needs,
    now: context.now,
    taskId,
    workspaceId,
  });
};

/** A task starts `waiting` until every task it needs has completed. */
const createTask = (
  context: Context,
  request: Request<"board.task.create">,
) => {
  const { parameters } = request;
  const { as, labels = [], needs = [], path, text, workspaceId } = parameters;
  const taskId = context.mint.id("task");
  const ready = requireCreatable(context, { parameters, taskId });
  insertThread(context, {
    author: boardActorOf(context.caller, as),
    boardId: ensureBoard(context, workspaceId),
    labels,
    path,
    text,
    threadId: taskId,
  });
  insertTask(context.database, { id: taskId, now: context.now, ready });
  insertNeeds(context.database, taskId, needs);
  return commit(context, request, {
    event: { path },
    eventType: "board.task.created",
    task: reread(context, taskId),
  });
};

const OLDEST_READY = `${TASK_SELECT} AND th.ledger_task_id IS NULL
  AND b.workspace_id = :workspaceId AND ${EFFECTIVE_STATE} = 'ready'
  AND (t.assignee IS NULL OR t.assignee = :agent)
  AND ${PATH_MATCH} AND ${LABELS_MATCH}
ORDER BY th.sequence LIMIT 1`;

const sessionAgentSchema = Schema.Struct({ agentId: Schema.String });

/**
 * The Agent an assignee must name: the one the claiming Session started
 * from, which the Node reads from its own record of that Session, never the
 * request's `as`, a label for the actor. A principal acting without a
 * Session, or a Session that started from no Agent, is no Agent.
 */
const boundAgentOf = (context: Context): string | undefined => {
  const sessionId = context.caller.session?.sessionId;
  if (sessionId === undefined) return undefined;
  const row = context.database
    .prepare(
      "SELECT agent_id AS agentId FROM session_agents WHERE session_id = ?",
    )
    .get(sessionId);
  return row === undefined
    ? undefined
    : Schema.decodeUnknownSync(sessionAgentSchema)(row).agentId;
};

/** An assigned task belongs to its Agent's Sessions; the Node refuses any other claimant. */
const requireAssignee = (context: Context, row: TaskRow): void => {
  if (row.assignee !== null && boundAgentOf(context) !== row.assignee)
    throw makeNodeRuntimeError(
      "board_task_assigned",
      `The task is kept for the Agent ${row.assignee}; only a Session of that Agent may claim it.`,
    );
};

/** The oldest ready board task under the path, open to the caller's bound agent, whose labels include every label given. */
const oldestReady = (
  context: Context,
  input: {
    readonly labels: readonly unknown[];
    readonly path: string;
    readonly workspaceId: string;
  },
): TaskRow => {
  const [ready] = decodeTaskRows(
    context.database.prepare(OLDEST_READY).all({
      agent: boundAgentOf(context) ?? "",
      labels: JSON.stringify(input.labels),
      now: context.now,
      path: input.path,
      workspaceId: input.workspaceId,
    }),
  );
  if (ready === undefined)
    throw makeNodeRuntimeError(
      "board_no_ready_task",
      `No task under ${input.path} is ready to claim.`,
      true,
    );
  return ready;
};

/** A Session claims while it lives; the Node refuses one that stopped, failed or no longer exists. */
const requireLiveSession = (context: Context, sessionId: string): void => {
  const row = context.database
    .prepare(
      `SELECT 1 AS live FROM sessions
       WHERE session_id = ? AND state NOT IN ('stopped', 'failed')`,
    )
    .get(sessionId);
  if (row === undefined)
    throw makeNodeRuntimeError(
      "role_denied",
      "An ended Session cannot claim a task.",
    );
};

const claimTarget = (
  context: Context,
  request: Request<"board.task.claim">,
): TaskRow => {
  const {
    expectedRevision,
    labels = [],
    path,
    taskId,
    workspaceId,
  } = request.parameters;
  if (taskId === undefined) {
    requireWorkspaceScope(context, workspaceId ?? "");
    return oldestReady(context, {
      labels,
      path: path ?? "",
      workspaceId: workspaceId ?? "",
    });
  }
  const row = requireBoardTask(context, taskId);
  requireRevision(row, expectedRevision ?? "");
  requireState(row, ["ready"], "a claim");
  requireAssignee(context, row);
  return row;
};

const claimTask = (context: Context, request: Request<"board.task.claim">) => {
  const sessionId = context.caller.session?.sessionId;
  if (sessionId !== undefined) requireLiveSession(context, sessionId);
  const claimant = boardActorOf(context.caller, request.parameters.as);
  const row = claimTarget(context, request);
  const token = context.mint.token();
  const leaseExpiresAt = leaseEnd(context.now, request.parameters.leaseSeconds);
  writeTask(context, row, {
    assignments: `state = 'claimed', claimant = :claimant,
     claimant_session_id = NULLIF(:sessionId, ''),
     claimant_session_ended = NULLIF(:ended, -1),
     claim_token_digest = :digest, claimed_at = :now,
     lease_expires_at = :leaseExpiresAt, outcome = NULL`,
    values: {
      claimant: actorJson(claimant),
      digest: claimTokenDigest(token),
      ended: sessionId === undefined ? -1 : 0,
      leaseExpiresAt,
      sessionId: sessionId ?? "",
    },
  });
  return commit(context, request, {
    claimToken: token,
    event: { claimant, leaseExpiresAt },
    eventType: "board.task.claimed",
    task: reread(context, row.id),
  });
};

type SettleRequest = Request<
  | "board.task.complete"
  | "board.task.fail"
  | "board.task.release"
  | "board.task.renew"
>;

/** A settle that ends the claim with a state and its outcome. */
const finish = (
  state: "completed" | "failed",
  outcome: string | undefined,
): TaskWrite & { readonly eventType: string } => ({
  assignments: `state = '${state}', outcome = NULLIF(:outcome, ''), ${CLEAR_CLAIM}`,
  eventType: `board.task.${state}`,
  values: { outcome: outcome ?? "" },
});

const settleWrite = (
  request: SettleRequest,
  now: string,
): TaskWrite & { readonly eventType: string } => {
  switch (request.method) {
    case "board.task.renew":
      return {
        assignments: "lease_expires_at = :leaseExpiresAt",
        eventType: "board.task.renewed",
        values: {
          leaseExpiresAt: leaseEnd(now, request.parameters.leaseSeconds),
        },
      };
    case "board.task.release":
      return {
        assignments: `state = 'ready', ${CLEAR_CLAIM}`,
        eventType: "board.task.released",
        values: {},
      };
    case "board.task.complete":
      return finish("completed", request.parameters.result);
    case "board.task.fail":
      return finish("failed", request.parameters.reason);
  }
};

/** Renew, release, complete and fail: the live claim's token first, then the revision. */
const settleTask = (context: Context, request: SettleRequest) => {
  const { claimToken, commandId, expectedRevision, taskId } =
    request.parameters;
  const row = requireBoardTask(context, taskId);
  requireLiveClaim(row, claimToken);
  requireRevision(row, expectedRevision);
  const write = settleWrite(request, context.now);
  writeTask(context, row, write);
  const result = commit(context, request, {
    event: { actor: boardActorOf(context.caller, request.parameters.as) },
    eventType: write.eventType,
    task: reread(context, taskId),
  });
  if (request.method === "board.task.complete")
    readyDependents(context.database, {
      commandId,
      now: context.now,
      taskId,
    });
  return result;
};

const CANCELLABLE = ["ready", "waiting", "claimed"] as const;
const FINISHED = ["completed", "failed", "cancelled"] as const;

/** Cancel ends a task that has not finished; reopen readies a finished one, or leaves it waiting while a task it needs has not completed. */
const cancelOrReopen = (
  context: Context,
  request: Request<"board.task.cancel" | "board.task.reopen">,
) => {
  const { expectedRevision, taskId } = request.parameters;
  const row = requireBoardTask(context, taskId);
  requireRevision(row, expectedRevision);
  const cancel = request.method === "board.task.cancel";
  requireState(
    row,
    cancel ? CANCELLABLE : FINISHED,
    cancel ? "a cancel" : "a reopen",
  );
  writeTask(context, row, {
    assignments: cancel
      ? `state = 'cancelled', ${CLEAR_CLAIM}`
      : `state = ${STATE_BY_NEEDS}, outcome = NULL, ${CLEAR_CLAIM}`,
    values: {},
  });
  return commit(context, request, {
    event: { actor: boardActorOf(context.caller, request.parameters.as) },
    eventType: cancel ? "board.task.cancelled" : "board.task.reopened",
    task: reread(context, taskId),
  });
};

const apply = (
  context: Context,
  request: BoardMutationRequest,
): BoardResult => {
  switch (request.method) {
    case "board.task.create":
      return createTask(context, request);
    case "board.task.claim":
      return claimTask(context, request);
    case "board.task.cancel":
    case "board.task.reopen":
      return cancelOrReopen(context, request);
    case "board.task.complete":
    case "board.task.fail":
    case "board.task.release":
    case "board.task.renew":
      return settleTask(context, request);
  }
};

/**
 * One immediate transaction per command: a command id already used returns
 * its recorded answer and changes nothing; otherwise the change and its
 * receipt commit together, or nothing does. The Node samples its clock once
 * the transaction holds the database's write lock, so no other Node's change
 * lands between the instant that judges a lease and the write.
 */
export const runTaskCommand = <TRequest extends BoardTaskChangeRequest>(
  context: Omit<Context, "now"> & { readonly sampleNow: () => string },
  request: TRequest,
  change: (context: Context, request: TRequest) => BoardResult,
): BoardResult =>
  inImmediateTransaction(context.database, () => {
    const atLock = { ...context, now: context.sampleNow() };
    const recorded = findPersistedCommand(
      context.database,
      boardCommandIdentity(context.caller, request),
    );
    return recorded === undefined
      ? change(atLock, request)
      : resultFromCommand(atLock, request, { persisted: recorded });
  });

export const mutateBoard = (
  context: Omit<Context, "now"> & { readonly sampleNow: () => string },
  request: BoardMutationRequest,
): BoardResult => runTaskCommand(context, request, apply);
