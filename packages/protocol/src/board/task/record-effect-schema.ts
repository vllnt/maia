import * as Schema from "effect/Schema";

import { agentIdentifierEffectSchema } from "../../agent/effect-schema.js";
import {
  aggregateRevisionEffectSchema,
  protocolIdentifierEffectSchema as id,
  recordedAtEffectSchema,
} from "../../envelope/effect-schema.js";
import { MAX_ORCHESTRATION_DIRECT_DEPENDENCIES } from "../../orchestration/index.js";
import {
  BOARD_SCHEMA_VERSION,
  boardActorEffectSchema,
  boardExternalActorEffectSchema,
  boardLabelEffectSchema,
  boardPathEffectSchema,
  boardTaskStateEffectSchema,
  boardTextEffectSchema,
  MAX_BOARD_LABELS,
} from "../model/effect-schema.js";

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
export const claimTokenEffectSchema = Schema.String.check(
  Schema.isBetweenLength(16, 128),
  Schema.isPattern(/^[A-Za-z0-9_-]+$/u),
);
export const outcomeEffectSchema = Schema.String.check(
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
export const leaseSecondsEffectSchema = Schema.Int.check(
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
const BOARD_TASK_ACTIVITY_KINDS = [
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
