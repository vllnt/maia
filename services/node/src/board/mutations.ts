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
  boardTaskUpdateResultSchema,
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
  type BoardCommandRequest,
  type BoardManageRequest,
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
  type ActivityEntry,
  appendActivity,
  type BoardSource,
  decodeTaskRows,
  EFFECTIVE_STATE,
  LABELS_MATCH,
  makeLedgerStates,
  PATH_MATCH,
  PRIORITY_RANK,
  projectTask,
  readTaskBody,
  readTaskRow,
  requireWorkspace,
  TASK_SELECT,
  type TaskRow,
  titleOf,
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

/** An owner's change's result. */
const parseManageResult = (
  method: BoardManageRequest["method"],
  value: unknown,
): BoardResult => {
  switch (method) {
    case "board.task.assign":
      return boardTaskAssignResultSchema.parse(value);
    case "board.task.needs.replace":
      return boardTaskNeedsReplaceResultSchema.parse(value);
    case "board.task.promote":
      return boardTaskPromoteResultSchema.parse(value);
    case "board.task.update":
      return boardTaskUpdateResultSchema.parse(value);
  }
};

const parseResult = (
  method: BoardTaskChangeRequest["method"],
  value: unknown,
): BoardResult => {
  switch (method) {
    case "board.task.assign":
    case "board.task.needs.replace":
    case "board.task.promote":
    case "board.task.update":
      return parseManageResult(method, value);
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

/**
 * The recorded answer, with the task's text and labels read back from its
 * root message and its title from that text, so a replay after a later
 * update reads the newer text consistently.
 */
export const recordedAnswer = (
  context: Context,
  commandId: string,
  persisted: PersistedCommandResult,
) => {
  const stored = decodeJson(persisted.resultJson);
  const task =
    Predicate.isObject(stored) && Predicate.isObject(stored.task)
      ? stored.task
      : {};
  const body = readTaskBody(context.database, persisted.targetId);
  return {
    commandId,
    delivery: persisted.duplicate ? "duplicate" : "new",
    receipt: commandReceiptFromPersisted(commandId, persisted),
    stored: Predicate.isObject(stored) ? stored : {},
    task: { ...task, ...body, title: titleOf(body.text) },
  };
};

const resultFromCommand = (
  context: Context,
  request: BoardTaskChangeRequest,
  answer: Answer,
): BoardResult => {
  requireAnswerable(request, answer);
  const { claimToken, persisted } = answer;
  const { stored: _stored, ...recorded } = recordedAnswer(
    context,
    request.parameters.commandId,
    persisted,
  );
  return parseResult(request.method, {
    ...(claimToken === undefined ? {} : { claimToken }),
    ...recorded,
    method: request.method,
  });
};

type CommitEntry = {
  readonly claimToken?: string;
  readonly event: Readonly<Record<string, unknown>>;
  /** The fields an update changed, which its activity entry names. */
  readonly fields?: readonly string[];
  /** The change, which names its event `board.task.<kind>` and its activity entry. */
  readonly kind: ActivityEntry["kind"];
  readonly task: BoardTask;
};

/** What a receipt keeps of the task: everything but its text and labels, which its root message holds, so every valid task fits. */
const recordedTask = ({
  labels: _labels,
  text: _text,
  ...task
}: BoardTask): Omit<BoardTask, "labels" | "text"> => task;

/** The event names the task, its revision and state; never a token or the text. */
const eventPayloadOf = ({
  event,
  task,
}: Pick<CommitEntry, "event" | "task">): string =>
  JSON.stringify({
    ...event,
    revision: task.revision,
    state: task.state,
    taskId: task.id,
  });

/** The change's receipt and its `board.task.<kind>` event in the open transaction; `result` sits beside the task the receipt keeps. */
export const persistChange = (
  context: Context,
  request: BoardCommandRequest,
  entry: Pick<CommitEntry, "event" | "kind" | "task"> & {
    readonly result?: Readonly<Record<string, unknown>>;
  },
): PersistedCommandResult =>
  commitCommandInCurrentTransaction(
    context.database,
    {
      ...boardCommandIdentity(context.caller, request),
      aggregateId: entry.task.id,
      aggregateType: BOARD_TASK_AGGREGATE_TYPE,
      eventPayloadJson: eventPayloadOf(entry),
      eventType: `board.task.${entry.kind}`,
      resultJson: JSON.stringify({
        ...entry.result,
        task: recordedTask(entry.task),
      }),
      targetId: entry.task.id,
      targetType: BOARD_TASK_AGGREGATE_TYPE,
    },
    context.now,
  );

/** The change's activity entry: who asked, through Maia, at the task's new revision. */
const recordActivity = (
  context: Context,
  request: BoardTaskChangeRequest,
  { fields, kind, task }: CommitEntry,
): void => {
  const { as, commandId } = request.parameters;
  appendActivity(context.database, {
    actor: boardActorOf(context.caller, as),
    at: context.now,
    commandId,
    ...(fields === undefined ? {} : { fields }),
    kind,
    origin: "maia",
    revision: task.revision,
    taskId: task.id,
  });
};

/** Records the change's receipt, event and activity entry in the open transaction. */
export const commit = (
  context: Context,
  request: BoardTaskChangeRequest,
  entry: CommitEntry,
): BoardResult => {
  recordActivity(context, request, entry);
  return resultFromCommand(context, request, {
    ...(entry.claimToken === undefined ? {} : { claimToken: entry.claimToken }),
    persisted: persistChange(context, request, entry),
  });
};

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

const effectiveState = (row: TaskRow): string => row.effectiveState ?? "";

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

/** A settle holds the live claim's token, in review too: a lapsed lease, an ended Session or another claim refuses it. */
const requireLiveClaim = (row: TaskRow, token: string): void => {
  if (
    !["claimed", "in_review"].includes(effectiveState(row)) ||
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
  context: Pick<Context, "database" | "now">,
  row: Pick<TaskRow, "id" | "revision">,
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

/** When a lease taken at `now` ends: after `seconds`, or the default lease. */
export const leaseEnd = (now: string, seconds?: number): string =>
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
const INSERT_MESSAGE = `INSERT INTO board_messages(message_id, thread_id, author, body, labels, links, created_at)
  VALUES (?, ?, ?, ?, ?, ?, ?)`;

/** A message in a thread; a thread's root message takes the thread's id. */
export const insertMessage = (
  { database, now }: Pick<Context, "database" | "now">,
  message: {
    readonly author: BoardActor;
    readonly id: string;
    readonly labels: readonly unknown[];
    readonly links?: readonly unknown[];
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
      JSON.stringify(message.links ?? []),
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

/**
 * A task starts `waiting` until every task it needs has completed, or in
 * `triage` when asked. People set the order: a Session's create sets no
 * priority.
 */
const requirePriorityAllowed = (
  context: Context,
  priority: BoardTask["priority"] | undefined,
): void => {
  if (context.caller.session !== undefined && priority !== undefined)
    throw makeNodeRuntimeError(
      "role_denied",
      "A Session cannot set a task's priority; a person does.",
    );
};

/** A created task's thread, its row in `triage`, `ready` or `waiting`, and what it needs. */
const insertCreated = (
  context: Context,
  input: {
    readonly parameters: Request<"board.task.create">["parameters"];
    readonly ready: boolean;
    readonly taskId: string;
  },
): void => {
  const { parameters, ready, taskId } = input;
  const { as, labels = [], needs = [], path, text } = parameters;
  const { priority, triage, workspaceId } = parameters;
  insertThread(context, {
    author: boardActorOf(context.caller, as),
    boardId: ensureBoard(context, workspaceId),
    labels,
    path,
    text,
    threadId: taskId,
  });
  insertTask(context.database, {
    id: taskId,
    now: context.now,
    priority: priority ?? "normal",
    ready,
    triage: triage === true,
  });
  insertNeeds(context.database, taskId, needs);
};

const createTask = (
  context: Context,
  request: Request<"board.task.create">,
) => {
  const { parameters } = request;
  const { path, priority } = parameters;
  requirePriorityAllowed(context, priority);
  const taskId = context.mint.id("task");
  const ready = requireCreatable(context, { parameters, taskId });
  insertCreated(context, { parameters, ready, taskId });
  return commit(context, request, {
    event: { path },
    kind: "created",
    task: reread(context, taskId),
  });
};

/** The ready tasks a claim may take, highest priority first, then oldest; a person's task is never among them. */
const NEXT_READY = `${TASK_SELECT} AND th.ledger_task_id IS NULL
  AND b.workspace_id = :workspaceId AND ${EFFECTIVE_STATE} = 'ready'
  AND (t.assignee IS NULL OR t.assignee = :agent) AND t.person_assignee IS NULL
  AND ${PATH_MATCH} AND ${LABELS_MATCH}
ORDER BY ${PRIORITY_RANK}, th.sequence LIMIT 1`;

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

/** An assigned task belongs to its Agent's Sessions, or to its person and that person's Sessions; the Node refuses any other claimant. */
const requireAssignee = (context: Context, row: TaskRow): void => {
  if (row.assignee !== null && boundAgentOf(context) !== row.assignee)
    throw makeNodeRuntimeError(
      "board_task_assigned",
      `The task is kept for the Agent ${row.assignee}; only a Session of that Agent may claim it.`,
    );
  if (
    row.personAssignee !== null &&
    context.caller.principal.id !== row.personAssignee
  )
    throw makeNodeRuntimeError(
      "board_task_assigned",
      "The task is kept for a person; only that person or their own Sessions may claim it.",
    );
};

/** The next ready board task under the path, open to the caller's bound agent, whose labels include every label given. */
const nextReady = (
  context: Context,
  input: {
    readonly labels: readonly unknown[];
    readonly path: string;
    readonly workspaceId: string;
  },
): TaskRow => {
  const [ready] = decodeTaskRows(
    context.database.prepare(NEXT_READY).all({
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
    return nextReady(context, {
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

/**
 * How a claim ends: a `lease` lapses on time; a `session` claim, which the
 * Node grants a Session it starts for a task and no request asks for, holds
 * until that Session ends.
 */
export type ClaimBinding = "lease" | "session";

/** The claiming Session, live, if any; a claim bound to a Session needs one. */
const requireClaimer = (
  context: Context,
  binding: ClaimBinding,
): string | undefined => {
  const sessionId = context.caller.session?.sessionId;
  if (sessionId !== undefined) requireLiveSession(context, sessionId);
  if (binding === "session" && sessionId === undefined)
    throw makeNodeRuntimeError(
      "role_denied",
      "A claim held until its Session ends needs a Session.",
    );
  return sessionId;
};

/**
 * The claim's columns: a lease claim stores its lease end and no Session, a
 * Session-bound one its Session and no lease. An empty `leaseExpiresAt` or
 * `sessionId` stores none.
 */
export const writeClaim = (
  context: Context,
  row: TaskRow,
  claim: {
    readonly claimant: BoardActor;
    readonly leaseExpiresAt: string;
    readonly sessionId: string;
    readonly token: string;
  },
): void => {
  const { claimant, leaseExpiresAt, sessionId, token } = claim;
  writeTask(context, row, {
    assignments: `state = 'claimed', claimant = :claimant,
     claimant_session_id = NULLIF(:sessionId, ''),
     claimant_session_ended = NULLIF(:ended, -1),
     claim_token_digest = :digest, claimed_at = :now,
     lease_expires_at = NULLIF(:leaseExpiresAt, ''), outcome = NULL`,
    values: {
      claimant: actorJson(claimant),
      digest: claimTokenDigest(token),
      ended: sessionId === "" ? -1 : 0,
      leaseExpiresAt,
      sessionId,
    },
  });
};

const claimTask = (
  context: Context,
  request: Request<"board.task.claim">,
  binding: ClaimBinding,
) => {
  const sessionId = requireClaimer(context, binding);
  const claimant = boardActorOf(context.caller, request.parameters.as);
  const row = claimTarget(context, request);
  const token = context.mint.token();
  const leaseExpiresAt =
    binding === "lease"
      ? leaseEnd(context.now, request.parameters.leaseSeconds)
      : "";
  writeClaim(context, row, {
    claimant,
    leaseExpiresAt,
    sessionId: sessionId ?? "",
    token,
  });
  return commit(context, request, {
    claimToken: token,
    event: {
      binding,
      claimant,
      ...(leaseExpiresAt === "" ? {} : { leaseExpiresAt }),
    },
    kind: "claimed",
    task: reread(context, row.id),
  });
};

type SettleRequest = Request<
  | "board.task.complete"
  | "board.task.fail"
  | "board.task.release"
  | "board.task.renew"
>;

type SettleWrite = TaskWrite & { readonly kind: CommitEntry["kind"] };

/** A settle that ends the claim with a state and its outcome. */
const finish = (
  state: "completed" | "failed",
  outcome: string | undefined,
): SettleWrite => ({
  assignments: `state = '${state}', outcome = NULLIF(:outcome, ''), ${CLEAR_CLAIM}`,
  kind: state,
  values: { outcome: outcome ?? "" },
});

const settleWrite = (request: SettleRequest, now: string): SettleWrite => {
  switch (request.method) {
    case "board.task.renew":
      return {
        assignments: `lease_expires_at = CASE WHEN lease_expires_at IS NULL
          THEN NULL ELSE :leaseExpiresAt END`,
        kind: "renewed",
        values: {
          leaseExpiresAt: leaseEnd(now, request.parameters.leaseSeconds),
        },
      };
    case "board.task.release":
      return {
        assignments: `state = 'ready', ${CLEAR_CLAIM}`,
        kind: "released",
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
  const actor = boardActorOf(context.caller, request.parameters.as);
  const result = commit(context, request, {
    event: { actor },
    kind: write.kind,
    task: reread(context, taskId),
  });
  if (request.method === "board.task.complete")
    readyDependents(context.database, {
      actor,
      commandId,
      now: context.now,
      taskId,
    });
  return result;
};

/** Every state a task has not finished in, a hold for a person included. */
const CANCELLABLE = [
  "triage",
  "ready",
  "waiting",
  "claimed",
  "in_review",
  "blocked",
] as const;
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
    kind: cancel ? "cancelled" : "reopened",
    task: reread(context, taskId),
  });
};

/** Every task change but a cancel, which goes through the kernel; `manage.ts` holds an assign. */
export type BoardLegacyMutationRequest = Exclude<
  BoardMutationRequest,
  Request<"board.task.cancel">
>;

const apply =
  (binding: ClaimBinding) =>
  (context: Context, request: BoardLegacyMutationRequest): BoardResult => {
    switch (request.method) {
      case "board.task.create":
        return createTask(context, request);
      case "board.task.claim":
        return claimTask(context, request, binding);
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
    return replayTaskCommand(atLock, request) ?? change(atLock, request);
  });

/** The recorded answer of a command id already used, inside the open transaction; `undefined` for a new command. */
export const replayTaskCommand = (
  context: Context,
  request: BoardTaskChangeRequest,
): BoardResult | undefined => {
  const recorded = findPersistedCommand(
    context.database,
    boardCommandIdentity(context.caller, request),
  );
  return recorded === undefined
    ? undefined
    : resultFromCommand(context, request, { persisted: recorded });
};

/** `board.task.cancel`'s change inside the open transaction, which the kernel runs. */
export const cancelTask = (
  context: Context,
  request: Request<"board.task.cancel">,
): BoardResult => cancelOrReopen(context, request);

export const mutateBoard = (
  context: Omit<Context, "now"> & { readonly sampleNow: () => string },
  request: BoardLegacyMutationRequest,
  binding: ClaimBinding = "lease",
): BoardResult => runTaskCommand(context, request, apply(binding));
