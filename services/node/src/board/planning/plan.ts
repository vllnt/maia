import {
  BOARD_AGGREGATE_TYPE,
  BOARD_TASK_AGGREGATE_TYPE,
  boardPlanRefusal,
  type BoardPlanTask,
  boardTaskPlanResultSchema,
} from "@maiaos/protocol";
import { Schema } from "effect";

import { commandReceiptFromPersisted } from "../../command-receipt/storage/index.js";
import { makeNodeRuntimeError } from "../../runtime/errors/index.js";
import {
  appendDerivedEvent,
  commitCommandInCurrentTransaction,
  findPersistedCommand,
  type PersistedCommandResult,
} from "../../storage/journal/index.js";
import { inImmediateTransaction } from "../../storage/transaction/index.js";
import {
  boardActorOf,
  boardCommandIdentity,
  type BoardPlanRequest,
  type BoardResult,
} from "../contract/index.js";
import { appendActivity, requireWorkspace } from "../records/index.js";
import { boardGraphRefusal } from "../tasks/index.js";
import {
  type Context,
  ensureBoard,
  insertThread,
  requireWithinLimits,
  requireWorkspaceScope,
} from "../tasks/index.js";
import {
  insertNeeds,
  insertTask,
  readBoardThread,
  requireWorkspaceAgent,
} from "../tasks/index.js";

/**
 * Board plans (BRD-1c): up to 32 tasks under one command id. Every check runs
 * before the first write and the whole plan commits in one transaction, so a
 * refused plan creates no task; a replay of the command id creates none and
 * answers with the tasks the first run created.
 */

const invalid = (message: string) =>
  makeNodeRuntimeError("board_plan_invalid", message);

type Planned = {
  readonly id: string;
  readonly key: string;
  readonly path: string;
  readonly revision: "1";
  readonly state: "ready" | "waiting";
};

const decodeRecorded = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Struct({ tasks: Schema.Array(Schema.Unknown) })),
);

const answer = (
  request: BoardPlanRequest,
  persisted: PersistedCommandResult,
): BoardResult => {
  const { commandId } = request.parameters;
  return boardTaskPlanResultSchema.parse({
    commandId,
    delivery: persisted.duplicate ? "duplicate" : "new",
    method: request.method,
    receipt: commandReceiptFromPersisted(commandId, persisted),
    tasks: decodeRecorded(persisted.resultJson).tasks,
  });
};

/**
 * A need that is no key of the plan names a task already on this
 * Workspace's board, and never a Run ledger task. Answers whether it
 * completed.
 */
const existingNeedCompleted = (
  context: Context,
  input: {
    readonly key: string;
    readonly taskId: string;
    readonly workspaceId: string;
  },
): boolean => {
  const found = readBoardThread(context.database, input.taskId);
  const named = `Task \`${input.key}\` needs \`${input.taskId}\``;
  if (typeof found?.ledgerTaskId === "string")
    throw invalid(
      `${named}, a Run ledger task; a board task cannot wait on it.`,
    );
  if (found?.workspaceId !== input.workspaceId || found.state === null)
    throw invalid(
      `${named}, which is no key of the plan and no task on this Workspace's board.`,
    );
  return found.state === "completed";
};

/** A task's assignee, when it names one, is an Agent of the Workspace's Project. */
const requirePlanAssignee = (
  context: Context,
  {
    task,
    workspaceId,
  }: { readonly task: BoardPlanTask; readonly workspaceId: string },
): void => {
  if (task.assignee !== undefined)
    requireWorkspaceAgent(
      context.database,
      { agentId: task.assignee, workspaceId },
      (message) => invalid(`Task \`${task.key}\`: ${message}`),
    );
};

/** Whether a task starts ready: it needs no task of the plan, and every task on the board it needs completed. */
const taskReady = (
  context: Context,
  input: {
    readonly keys: ReadonlySet<string>;
    readonly task: BoardPlanTask;
    readonly workspaceId: string;
  },
): boolean => {
  const { keys, task, workspaceId } = input;
  requireWithinLimits(
    { labels: task.labels ?? [], text: task.text },
    `Task \`${task.key}\`: `,
  );
  requirePlanAssignee(context, { task, workspaceId });
  return (task.needs ?? [])
    .map(
      (need) =>
        !keys.has(need) &&
        existingNeedCompleted(context, {
          key: task.key,
          taskId: need,
          workspaceId,
        }),
    )
    .every(Boolean);
};

/**
 * A key never names a thread already on this Workspace's board, so a
 * `needs` entry means one task alone: a key of the plan or a task on the board.
 */
const requireUnshadowedKey = (
  context: Context,
  input: { readonly key: string; readonly workspaceId: string },
): void => {
  if (
    readBoardThread(context.database, input.key)?.workspaceId ===
    input.workspaceId
  )
    throw invalid(
      `The key \`${input.key}\` is the id of a thread on this Workspace's board; choose another key.`,
    );
};

/** Each task's key and whether it starts ready, after the whole plan passed every check. */
const requirePlan = (
  context: Context,
  request: BoardPlanRequest,
): ReadonlyMap<string, boolean> => {
  const { tasks, workspaceId } = request.parameters;
  requireWorkspaceScope(context, workspaceId);
  requireWorkspace(context.database, workspaceId);
  const refusal = boardPlanRefusal(tasks);
  if (refusal !== undefined) throw invalid(refusal);
  const keys = new Set(tasks.map(({ key }) => key));
  keys.forEach((key) => {
    requireUnshadowedKey(context, { key, workspaceId });
  });
  const readiness = new Map(
    tasks.map((task) => [
      task.key,
      taskReady(context, { keys, task, workspaceId }),
    ]),
  );
  const graph = boardGraphRefusal(context.database, {
    existing: false,
    tasks: tasks.map(({ key, needs = [] }) => ({ id: key, needs })),
  });
  if (graph !== undefined) throw invalid(`The plan ${graph}`);
  return readiness;
};

type PlannedInput = {
  readonly author: ReturnType<typeof boardActorOf>;
  readonly boardId: string;
  readonly commandId: string;
  readonly id: string;
  readonly ready: boolean;
  readonly task: BoardPlanTask;
};

const insertPlannedTask = (context: Context, input: PlannedInput): Planned => {
  const { author, boardId, commandId, id, ready, task } = input;
  const { assignee, key, labels = [], path, text } = task;
  const { database, now } = context;
  insertThread(context, { author, boardId, labels, path, text, threadId: id });
  insertTask(database, {
    ...(assignee === undefined ? {} : { assignee }),
    id,
    now,
    ready,
  });
  appendActivity(database, {
    actor: author,
    at: now,
    commandId,
    kind: "created",
    origin: "maia",
    revision: 1,
    taskId: id,
  });
  return { id, key, path, revision: "1", state: ready ? "ready" : "waiting" };
};

/** Every task's thread and row first, then what each needs, since a need may name a later task. */
const insertPlan = (
  context: Context,
  request: BoardPlanRequest,
  readiness: ReadonlyMap<string, boolean>,
): { readonly boardId: string; readonly planned: readonly Planned[] } => {
  const { as, commandId, tasks, workspaceId } = request.parameters;
  const boardId = ensureBoard(context, workspaceId);
  const author = boardActorOf(context.caller, as);
  const ids = new Map(tasks.map(({ key }) => [key, context.mint.id("task")]));
  const idOf = (key: string): string => ids.get(key) ?? key;
  const planned = tasks.map((task) =>
    insertPlannedTask(context, {
      author,
      boardId,
      commandId,
      id: idOf(task.key),
      ready: readiness.get(task.key) === true,
      task,
    }),
  );
  tasks.forEach((task) => {
    insertNeeds(context.database, idOf(task.key), (task.needs ?? []).map(idOf));
  });
  return { boardId, planned };
};

/** Each planned task's created event at its first revision, so its journal revision matches its row. */
const appendCreatedEvents = (
  context: Context,
  commandId: string,
  planned: readonly Planned[],
): void => {
  planned.forEach(({ id, path, revision, state }) => {
    appendDerivedEvent(context.database, {
      aggregateId: id,
      aggregateType: BOARD_TASK_AGGREGATE_TYPE,
      commandId,
      kind: "board.task.created",
      payloadJson: JSON.stringify({ path, revision, state, taskId: id }),
      recordedAt: context.now,
    });
  });
};

/** The plan's receipt on the board, then each task's created event at its first revision. */
const recordPlan = (
  context: Context,
  request: BoardPlanRequest,
  { boardId, planned }: ReturnType<typeof insertPlan>,
): PersistedCommandResult => {
  const { commandId, workspaceId } = request.parameters;
  const persisted = commitCommandInCurrentTransaction(
    context.database,
    {
      ...boardCommandIdentity(context.caller, request),
      aggregateId: boardId,
      aggregateType: BOARD_AGGREGATE_TYPE,
      eventPayloadJson: JSON.stringify({
        taskCount: planned.length,
        workspaceId,
      }),
      eventType: "board.task.planned",
      resultJson: JSON.stringify({ tasks: planned }),
      targetId: boardId,
      targetType: BOARD_AGGREGATE_TYPE,
    },
    context.now,
  );
  appendCreatedEvents(context, commandId, planned);
  return persisted;
};

/** One immediate transaction: a recorded command id answers as before; otherwise the Node checks the whole plan, then writes it with its receipt. */
export const planBoardTasks = (
  context: Omit<Context, "now"> & { readonly sampleNow: () => string },
  request: BoardPlanRequest,
): BoardResult =>
  inImmediateTransaction(context.database, () => {
    const atLock = { ...context, now: context.sampleNow() };
    const recorded = findPersistedCommand(
      context.database,
      boardCommandIdentity(context.caller, request),
    );
    if (recorded !== undefined) return answer(request, recorded);
    const readiness = requirePlan(atLock, request);
    const written = insertPlan(atLock, request, readiness);
    return answer(request, recordPlan(atLock, request, written));
  });
