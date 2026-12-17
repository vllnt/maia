import * as Schema from "effect/Schema";

import { agentIdentifierEffectSchema } from "../agent/effect-schema.js";
import { commandReceiptEffectSchema } from "../command-receipt/effect-schema.js";
import {
  aggregateRevisionEffectSchema,
  protocolIdentifierEffectSchema as id,
  recordedAtEffectSchema,
} from "../envelope/effect-schema.js";
import { MAX_ORCHESTRATION_DIRECT_DEPENDENCIES } from "../orchestration/index.js";

import {
  BOARD_SCHEMA_VERSION,
  boardActorEffectSchema,
  boardAgentNameEffectSchema,
  boardExternalActorEffectSchema,
  boardLabelEffectSchema,
  boardMessageEffectSchema,
  boardPathEffectSchema,
  boardTaskLaneStateEffectSchema,
  boardTaskStateEffectSchema,
  boardTextEffectSchema,
  MAX_BOARD_LABELS,
} from "./model-effect-schema.js";

/** A claim lasts 5 minutes unless the claimant asks for 30 seconds to 1 hour. */
export const DEFAULT_BOARD_LEASE_SECONDS = 300;
export const MIN_BOARD_LEASE_SECONDS = 30;
export const MAX_BOARD_LEASE_SECONDS = 3600;
export const MAX_BOARD_TASK_PAGE_SIZE = 100;
/** The most messages one page of a thread reads back, in `board.thread.show` and `board.task.show` alike. */
export const MAX_BOARD_THREAD_MESSAGES = 100;
/** A task's title is the first line of its text, cut to this length in characters. */
export const MAX_BOARD_TASK_TITLE_LENGTH = 120;
export const MAX_BOARD_OUTCOME_BYTES = 8 * 1024;
/** A task waits on at most 8 others, the Run ledger's bound on direct dependencies. */
export const MAX_BOARD_TASK_NEEDS = MAX_ORCHESTRATION_DIRECT_DEPENDENCIES;
/**
 * The held tasks a Session result lists, newest claim first; past this
 * bound, `board.task.list` with `sessionId` pages through every one.
 */
export const MAX_BOARD_HELD_TASKS = 10;
/** Receipts of task changes name this target type and the task's id. */
export const BOARD_TASK_AGGREGATE_TYPE = "board_task";

const utf8 = new TextEncoder();

/** A task revision: the first is 1, and each change adds one. */
export const revisionEffectSchema = aggregateRevisionEffectSchema.check(
  Schema.isPattern(/^[1-9]\d*$/u),
);
/** The secret a claim returns once; every settle of that claim carries it. */
const claimTokenEffectSchema = Schema.String.check(
  Schema.isBetweenLength(16, 128),
  Schema.isPattern(/^[A-Za-z0-9_-]+$/u),
);
const outcomeEffectSchema = Schema.String.check(
  Schema.makeFilter(
    (value) => {
      const length = utf8.encode(value).byteLength;
      return (
        length >= 1 &&
        length <= MAX_BOARD_OUTCOME_BYTES &&
        !value.includes("\0")
      );
    },
    {
      expected: `text encoded as 1 to ${String(MAX_BOARD_OUTCOME_BYTES)} UTF-8 bytes without NUL`,
    },
  ),
  Schema.isMaxLength(MAX_BOARD_OUTCOME_BYTES),
);
export const labelsEffectSchema = Schema.Array(boardLabelEffectSchema).check(
  Schema.isMaxLength(MAX_BOARD_LABELS),
);
/** The tasks a task waits on, each once: the task turns ready when every one of them completed. */
export const needsEffectSchema = Schema.Array(id).check(
  Schema.isMaxLength(MAX_BOARD_TASK_NEEDS),
  Schema.makeFilter((ids) => new Set(ids).size === ids.length, {
    expected: "task ids named at most once",
  }),
);
const leaseSecondsEffectSchema = Schema.Int.check(
  Schema.isBetween({
    maximum: MAX_BOARD_LEASE_SECONDS,
    minimum: MIN_BOARD_LEASE_SECONDS,
  }),
);

/**
 * The order a ready claim takes tasks in, first to last; a task starts
 * `normal`, and every task stored before priorities reads `normal`.
 */
export const BOARD_TASK_PRIORITIES = [
  "urgent",
  "high",
  "normal",
  "low",
] as const;
export const boardTaskPriorityEffectSchema = Schema.Literals(
  BOARD_TASK_PRIORITIES,
);

/**
 * Who holds a claimed or in-review task, since when, and how the claim ends.
 * A `lease` claim lapses when its lease runs out or its Session ends; a
 * `session` claim has no lease and holds until its Session ends, when the
 * task reads `blocked` for a person.
 */
export const boardClaimEffectSchema = Schema.Struct({
  binding: Schema.Literals(["lease", "session"]),
  claimant: boardActorEffectSchema,
  claimedAt: recordedAtEffectSchema,
  leaseExpiresAt: Schema.optional(recordedAtEffectSchema),
}).check(
  Schema.makeFilter(
    (claim) =>
      (claim.binding === "lease") === (claim.leaseExpiresAt !== undefined),
    { expected: "a lease end exactly on a lease claim" },
  ),
);

/**
 * A task a Session holds: a live claim the Session made. A completed,
 * released, lapsed or lost claim, and every claim of an ended Session, is not
 * held. A `session` claim has no lease end.
 */
export const boardHeldTaskEffectSchema = Schema.Struct({
  claimedAt: recordedAtEffectSchema,
  id,
  leaseExpiresAt: Schema.optional(recordedAtEffectSchema),
  state: Schema.Literal("claimed"),
  title: Schema.String.check(
    Schema.isBetweenLength(1, MAX_BOARD_TASK_TITLE_LENGTH),
  ),
});

const summaryFields = {
  /** The one Agent whose Sessions may claim the task; the Node refuses a claim by any other. */
  assignee: Schema.optional(agentIdentifierEffectSchema),
  author: Schema.optional(boardActorEffectSchema),
  /** Present while a live claim holds the task. */
  claim: Schema.optional(boardClaimEffectSchema),
  createdAt: recordedAtEffectSchema,
  id,
  labels: labelsEffectSchema,
  /** The tasks this one waits on, in the order given; absent when it waits on none. */
  needs: Schema.optional(needsEffectSchema.check(Schema.isMinLength(1))),
  /** `run-ledger`: a Run ledger task, which reads here while `run.ledger.*` owns its changes. */
  ownedBy: Schema.Literals(["board", "run-ledger"]),
  path: boardPathEffectSchema,
  /** The person the task waits for: a ready claim passes it by, and that person's own Sessions alone claim it by id. */
  personAssignee: Schema.optional(id),
  priority: boardTaskPriorityEffectSchema,
  /** Every change compares it; a Run ledger task shows its ledger revision. */
  revision: revisionEffectSchema,
  schemaVersion: Schema.Literal(BOARD_SCHEMA_VERSION),
  state: boardTaskStateEffectSchema,
  title: Schema.String.check(
    Schema.isBetweenLength(1, MAX_BOARD_TASK_TITLE_LENGTH),
  ),
  updatedAt: recordedAtEffectSchema,
  workspaceId: id,
};

type SummaryView = {
  readonly assignee?: unknown;
  readonly claim?: unknown;
  readonly ownedBy: string;
  readonly personAssignee?: unknown;
  readonly state: string;
};

/** A claim on every claimed or in-review board task and on no other, and an Agent or a person assignee, never both. */
const summaryHolds = (task: SummaryView): boolean =>
  (task.assignee === undefined || task.personAssignee === undefined) &&
  (task.ownedBy === "run-ledger"
    ? task.claim === undefined
    : (task.state === "claimed" || task.state === "in_review") ===
      (task.claim !== undefined));

export const boardTaskSummaryEffectSchema = Schema.Struct(summaryFields).check(
  Schema.makeFilter(summaryHolds, {
    expected:
      "a claim exactly on a claimed or in-review board task and at most one assignee",
  }),
);

/** What a change to a task did, oldest first; `fields` names what an update changed. */
export const BOARD_TASK_ACTIVITY_KINDS = [
  "assigned",
  "cancelled",
  "claimed",
  "completed",
  "created",
  "delegated",
  "failed",
  "needs.replaced",
  "promoted",
  "readied",
  "released",
  "renewed",
  "reopened",
  "session.ended",
  "updated",
] as const;
export const BOARD_TASK_UPDATE_FIELDS = [
  "labels",
  "path",
  "priority",
  "state",
  "text",
] as const;

/**
 * One entry of a task's activity, which never changes once written: who
 * (an `external` account appears here and never acts), from where (`maia`
 * for a request, `node` for
 * the Node's own change, `sync` for a code host's), and the revision the
 * change made or, for `session.ended`, read.
 */
export const boardTaskActivityEffectSchema = Schema.Struct({
  actor: Schema.Union([boardActorEffectSchema, boardExternalActorEffectSchema]),
  at: recordedAtEffectSchema,
  fields: Schema.optional(
    Schema.Array(Schema.Literals(BOARD_TASK_UPDATE_FIELDS)).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(BOARD_TASK_UPDATE_FIELDS.length),
    ),
  ),
  kind: Schema.Literals(BOARD_TASK_ACTIVITY_KINDS),
  origin: Schema.Literals(["maia", "node", "sync"]),
  revision: revisionEffectSchema,
});

export const boardTaskEffectSchema = Schema.Struct({
  ...summaryFields,
  /** Why a failed task failed. */
  reason: Schema.optional(outcomeEffectSchema),
  /** What a completed task produced, when its claimant said. */
  result: Schema.optional(outcomeEffectSchema),
  text: boardTextEffectSchema,
}).check(
  Schema.makeFilter(
    (task) =>
      summaryHolds(task) &&
      (task.result === undefined || task.state === "completed") &&
      (task.reason === undefined || task.state === "failed"),
    {
      expected:
        "a claim on a claimed task, at most one assignee, a result on a completed one and a reason on a failed one",
    },
  ),
);

/** The agent a principal's request acts as: `<agent> via <principal>`; it never adds access. */
export const asField = { as: Schema.optional(boardAgentNameEffectSchema) };
const changeFields = { commandId: id, expectedRevision: revisionEffectSchema };

/** A task's text: board text with more than whitespace, since a delegation makes it the goal of a Session. */
export const boardTaskTextEffectSchema = boardTextEffectSchema.check(
  Schema.makeFilter((value) => value.trim().length > 0, {
    expected: "task text that is not only whitespace",
  }),
);

/** A root message at a path: what a post and a task both start from. */
export const postFields = {
  ...asField,
  commandId: id,
  labels: Schema.optional(labelsEffectSchema),
  path: boardPathEffectSchema,
  text: boardTextEffectSchema,
  workspaceId: id,
};

/**
 * What a Session's create tool takes: the create input before priority and
 * triage, so the tool's wire does not change. `board.task.create` itself
 * lets a Session file into triage, and refuses a Session's priority.
 */
export const boardTaskCreateToolInputEffectSchema = Schema.Struct({
  ...postFields,
  needs: Schema.optional(needsEffectSchema),
  text: boardTaskTextEffectSchema,
});

/**
 * A task starts `waiting` while a task it needs has not completed, else
 * `ready`; with `triage` it starts in triage until a person accepts it.
 */
export const boardTaskCreateParametersEffectSchema = Schema.Struct({
  ...boardTaskCreateToolInputEffectSchema.fields,
  priority: Schema.optional(boardTaskPriorityEffectSchema),
  triage: Schema.optional(Schema.Literal(true)),
});

/**
 * One task by id at its revision, or the first ready task under `path`
 * (whole segments) whose labels include every label given: the highest
 * priority, then the oldest.
 */
export const boardTaskClaimParametersEffectSchema = Schema.Struct({
  ...asField,
  commandId: id,
  expectedRevision: Schema.optional(revisionEffectSchema),
  labels: Schema.optional(labelsEffectSchema),
  leaseSeconds: Schema.optional(leaseSecondsEffectSchema),
  path: Schema.optional(boardPathEffectSchema),
  taskId: Schema.optional(id),
  workspaceId: Schema.optional(id),
}).check(
  Schema.makeFilter(
    (value) =>
      value.taskId === undefined
        ? value.expectedRevision === undefined &&
          value.workspaceId !== undefined &&
          value.path !== undefined
        : value.expectedRevision !== undefined &&
          value.workspaceId === undefined &&
          value.path === undefined &&
          value.labels === undefined,
    {
      expected:
        "taskId with expectedRevision, or workspaceId with path and optional labels",
    },
  ),
);

const settleFields = {
  ...asField,
  ...changeFields,
  claimToken: claimTokenEffectSchema,
  taskId: id,
};

export const boardTaskRenewParametersEffectSchema = Schema.Struct({
  ...settleFields,
  leaseSeconds: Schema.optional(leaseSecondsEffectSchema),
});
export const boardTaskReleaseParametersEffectSchema =
  Schema.Struct(settleFields);
export const boardTaskCompleteParametersEffectSchema = Schema.Struct({
  ...settleFields,
  result: Schema.optional(outcomeEffectSchema),
});
export const boardTaskFailParametersEffectSchema = Schema.Struct({
  ...settleFields,
  reason: outcomeEffectSchema,
});
export const boardTaskCancelParametersEffectSchema = Schema.Struct({
  ...asField,
  ...changeFields,
  taskId: id,
});
export const boardTaskReopenParametersEffectSchema =
  boardTaskCancelParametersEffectSchema;

/**
 * A person's change to a task's text, labels, path or priority, or a move
 * of its state: `accepted` takes a triage or blocked task to the backlog
 * (`ready`, or `waiting` on a need), `in_review` and `claimed` move a held
 * task to review and back. Each records an `updated` activity entry.
 */
export const boardTaskUpdateParametersEffectSchema = Schema.Struct({
  ...asField,
  ...changeFields,
  labels: Schema.optional(labelsEffectSchema),
  path: Schema.optional(boardPathEffectSchema),
  priority: Schema.optional(boardTaskPriorityEffectSchema),
  state: Schema.optional(Schema.Literals(["accepted", "claimed", "in_review"])),
  taskId: id,
  text: Schema.optional(boardTaskTextEffectSchema),
}).check(
  Schema.makeFilter(
    (value) =>
      BOARD_TASK_UPDATE_FIELDS.some((field) => value[field] !== undefined),
    { expected: "at least one of labels, path, priority, state or text" },
  ),
);

/**
 * A Workspace's tasks, the tasks a Session holds (`sessionId`), the tasks
 * any Session of a Project holds (`projectId`), or every task on the boards
 * of a Project's Workspaces, held or not (`inProjectId`); filters given
 * together intersect. A list by Project alone spans the Project's Workspaces.
 */
const listParameters = <TState extends Schema.Top>(state: TState) =>
  Schema.Struct({
    afterCursor: Schema.optional(id),
    /** The tasks on the boards of this Project's Workspaces, whoever holds them. */
    inProjectId: Schema.optional(id),
    /** Every label given must be on the task. */
    labels: Schema.optional(labelsEffectSchema),
    limit: Schema.optional(
      Schema.Int.check(
        Schema.isBetween({ maximum: MAX_BOARD_TASK_PAGE_SIZE, minimum: 1 }),
      ),
    ),
    /** The path and every path below it, on whole segments. */
    path: Schema.optional(boardPathEffectSchema),
    projectId: Schema.optional(id),
    sessionId: Schema.optional(id),
    state: Schema.optional(state),
    workspaceId: Schema.optional(id),
  }).check(
    Schema.makeFilter(
      (value) =>
        value.workspaceId !== undefined ||
        value.sessionId !== undefined ||
        value.projectId !== undefined ||
        value.inProjectId !== undefined,
      { expected: "a workspaceId, sessionId, projectId or inProjectId" },
    ),
  );
export const boardTaskListParametersEffectSchema = listParameters(
  boardTaskStateEffectSchema,
);
/** What a Session's list tool takes: the lane states, without intake and review. */
export const boardTaskListToolInputEffectSchema = listParameters(
  boardTaskLaneStateEffectSchema,
);
/** A page of a thread's messages: after a cursor, at most `limit`. A task's thread pages as any other thread does. */
export const messagePageFields = {
  afterCursor: Schema.optional(id),
  limit: Schema.optional(
    Schema.Int.check(
      Schema.isBetween({ maximum: MAX_BOARD_THREAD_MESSAGES, minimum: 1 }),
    ),
  ),
};
/** A thread's replies: its messages after the root. */
export const replyCountEffectSchema = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(0),
);
export const boardTaskShowParametersEffectSchema = Schema.Struct({
  ...messagePageFields,
  taskId: id,
});

const mutation = {
  commandId: id,
  delivery: Schema.Literals(["duplicate", "new"]),
  receipt: commandReceiptEffectSchema,
  task: boardTaskEffectSchema,
};

type MutationView = {
  readonly commandId: string;
  readonly method: string;
  readonly receipt: typeof commandReceiptEffectSchema.Type;
  readonly task: { readonly id: string; readonly revision: string };
};
/** The receipt names the command, the task and the revision the change made. */
const receiptBinds = (value: MutationView): boolean =>
  value.receipt.commandId === value.commandId &&
  value.receipt.method === value.method &&
  value.receipt.target.type === BOARD_TASK_AGGREGATE_TYPE &&
  value.receipt.target.id === value.task.id &&
  value.receipt.aggregateRevision === value.task.revision;

const mutationResult = <TMethod extends string>(
  method: TMethod,
  state: (task: typeof boardTaskEffectSchema.Type) => boolean,
) =>
  Schema.Struct({
    ...mutation,
    method: Schema.Literal(method),
  }).check(
    Schema.makeFilter((value) => receiptBinds(value) && state(value.task), {
      expected: `a ${method} result bound to its receipt`,
    }),
  );

const isState =
  (expected: string) =>
  (task: { readonly state: string }): boolean =>
    task.state === expected;

/** A task it needs to wait on leaves a created or reopened task `waiting`. */
const readyOrWaiting = (task: { readonly state: string }): boolean =>
  task.state === "ready" || task.state === "waiting";

export const boardTaskCreateResultEffectSchema = mutationResult(
  "board.task.create",
  (task) =>
    (readyOrWaiting(task) || task.state === "triage") && task.revision === "1",
);
export const boardTaskClaimResultEffectSchema = Schema.Struct({
  ...mutation,
  claimToken: claimTokenEffectSchema,
  method: Schema.Literal("board.task.claim"),
}).check(
  Schema.makeFilter(
    (value) => receiptBinds(value) && value.task.claim !== undefined,
    { expected: "a claimed task bound to its receipt" },
  ),
);
export const boardTaskRenewResultEffectSchema = mutationResult(
  "board.task.renew",
  (task) => task.claim !== undefined,
);
export const boardTaskReleaseResultEffectSchema = mutationResult(
  "board.task.release",
  isState("ready"),
);
export const boardTaskCompleteResultEffectSchema = mutationResult(
  "board.task.complete",
  isState("completed"),
);
export const boardTaskFailResultEffectSchema = mutationResult(
  "board.task.fail",
  isState("failed"),
);
export const boardTaskCancelResultEffectSchema = mutationResult(
  "board.task.cancel",
  isState("cancelled"),
);
export const boardTaskReopenResultEffectSchema = mutationResult(
  "board.task.reopen",
  readyOrWaiting,
);
export const boardTaskUpdateResultEffectSchema = mutationResult(
  "board.task.update",
  () => true,
);

/** Oldest first; a list by Project alone may span its Workspaces. */
export const boardTaskListResultEffectSchema = Schema.Struct({
  items: Schema.Array(boardTaskSummaryEffectSchema).check(
    Schema.isMaxLength(MAX_BOARD_TASK_PAGE_SIZE),
  ),
  method: Schema.Literal("board.task.list"),
  nextCursor: Schema.optional(id),
}).check(
  Schema.makeFilter(
    (value) => value.nextCursor === undefined || value.items.length > 0,
    { expected: "a cursor only after items" },
  ),
);
/**
 * One page of the task's thread, root first on the first page; `nextCursor`
 * names where the next page starts. `activity` holds the task's newest
 * entries, oldest first.
 */
export const boardTaskShowResultEffectSchema = Schema.Struct({
  activity: Schema.Array(boardTaskActivityEffectSchema).check(
    Schema.isMaxLength(MAX_BOARD_THREAD_MESSAGES),
  ),
  messages: Schema.Array(boardMessageEffectSchema).check(
    Schema.isMaxLength(MAX_BOARD_THREAD_MESSAGES),
  ),
  method: Schema.Literal("board.task.show"),
  nextCursor: Schema.optional(id),
  /** Every reply the thread has, on this page or not. */
  replyCount: replyCountEffectSchema,
  task: boardTaskEffectSchema,
}).check(
  Schema.makeFilter(
    (value) =>
      value.messages.every((message) => message.threadId === value.task.id) &&
      (value.nextCursor === undefined || value.messages.length > 0),
    { expected: "the task's own messages, and a cursor only after messages" },
  ),
);

export const request = <TMethod extends string, TParameters extends Schema.Top>(
  method: TMethod,
  parameters: TParameters,
) => Schema.Struct({ method: Schema.Literal(method), parameters });

export const boardRequestEffectSchema = Schema.Union([
  request("board.task.cancel", boardTaskCancelParametersEffectSchema),
  request("board.task.claim", boardTaskClaimParametersEffectSchema),
  request("board.task.complete", boardTaskCompleteParametersEffectSchema),
  request("board.task.create", boardTaskCreateParametersEffectSchema),
  request("board.task.fail", boardTaskFailParametersEffectSchema),
  request("board.task.list", boardTaskListParametersEffectSchema),
  request("board.task.release", boardTaskReleaseParametersEffectSchema),
  request("board.task.renew", boardTaskRenewParametersEffectSchema),
  request("board.task.reopen", boardTaskReopenParametersEffectSchema),
  request("board.task.show", boardTaskShowParametersEffectSchema),
  request("board.task.update", boardTaskUpdateParametersEffectSchema),
]);

export const boardResultEffectSchema = Schema.Union([
  boardTaskCancelResultEffectSchema,
  boardTaskClaimResultEffectSchema,
  boardTaskCompleteResultEffectSchema,
  boardTaskCreateResultEffectSchema,
  boardTaskFailResultEffectSchema,
  boardTaskListResultEffectSchema,
  boardTaskReleaseResultEffectSchema,
  boardTaskRenewResultEffectSchema,
  boardTaskReopenResultEffectSchema,
  boardTaskShowResultEffectSchema,
  boardTaskUpdateResultEffectSchema,
]);
