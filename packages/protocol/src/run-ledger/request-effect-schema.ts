import * as Schema from "effect/Schema";

import {
  aggregateRevisionEffectSchema,
  protocolIdentifierEffectSchema as id,
  recordedAtEffectSchema,
} from "../envelope/effect-schema.js";
import {
  isValidOrchestrationTaskSetProjection,
  orchestrationTaskInputEffectSchema,
} from "../orchestration/effect-schema.js";
import {
  MAX_ORCHESTRATION_DIRECT_DEPENDENCIES,
  MAX_ORCHESTRATION_TASKS_PER_RUN,
} from "../orchestration/index.js";

export const RUN_LEDGER_SCHEMA_VERSION = "maia.run-ledger/v1";
/** A Task stops being ready after its third failed dispatch. */
export const MAX_RUN_LEDGER_FAILED_DISPATCHES = 3;
export const MAX_RUN_LEDGER_EVIDENCE_BYTES = 8 * 1024;
export const MAX_RUN_LEDGER_LIST_PAGE_SIZE = 100;

const utf8 = new TextEncoder();

export const runLedgerRevisionEffectSchema =
  aggregateRevisionEffectSchema.check(Schema.isPattern(/^[1-9]\d*$/u));
const ordinalEffectSchema = Schema.Int.check(
  Schema.isBetween({ maximum: MAX_RUN_LEDGER_FAILED_DISPATCHES, minimum: 1 }),
);
const countEffectSchema = Schema.Int.check(
  Schema.isBetween({ maximum: MAX_ORCHESTRATION_TASKS_PER_RUN, minimum: 0 }),
);
export const runLedgerEvidenceEffectSchema = Schema.String.check(
  Schema.makeFilter(
    (value) => {
      const length = utf8.encode(value).byteLength;
      return (
        length >= 1 &&
        length <= MAX_RUN_LEDGER_EVIDENCE_BYTES &&
        !value.includes("\0")
      );
    },
    { expected: "evidence encoded as 1 to 8192 UTF-8 bytes without NUL" },
  ),
);

/** Derived from the dispatches and the dependencies; never stored. */
export const runLedgerTaskStateEffectSchema = Schema.Literals([
  "blocked",
  "ready",
  "active",
  "succeeded",
  "stopped",
]);
const runLedgerOutcomeEffectSchema = Schema.Literals(["succeeded", "failed"]);
const runLedgerDispatchStateEffectSchema = Schema.Literals([
  "active",
  "succeeded",
  "failed",
]);

const dispatchFields = {
  createdAt: recordedAtEffectSchema,
  id,
  ordinal: ordinalEffectSchema,
  sessionId: id,
  settledTurnId: Schema.optional(id),
  state: runLedgerDispatchStateEffectSchema,
  /** The turn the dispatch queued on its Session. */
  turnId: id,
  updatedAt: recordedAtEffectSchema,
};

const settlementMatchesState = (value: {
  readonly evidence?: string;
  readonly settledTurnId?: string;
  readonly state: string;
}): boolean =>
  value.state === "active"
    ? value.settledTurnId === undefined && value.evidence === undefined
    : value.settledTurnId !== undefined;

export const runLedgerDispatchSummaryEffectSchema = Schema.Struct(
  dispatchFields,
).check(
  Schema.makeFilter(settlementMatchesState, {
    expected: "a settled dispatch that names its settled turn",
  }),
);

export const runLedgerDispatchEffectSchema = Schema.Struct({
  ...dispatchFields,
  evidence: Schema.optional(runLedgerEvidenceEffectSchema),
}).check(
  Schema.makeFilter(
    (value) =>
      settlementMatchesState(value) &&
      (value.state === "active") === (value.evidence === undefined),
    { expected: "a settled dispatch with its turn and evidence" },
  ),
);

type DispatchView = {
  readonly ordinal: number;
  readonly state: string;
};

/** Ordinals run 1..n; every dispatch but the last has failed. */
const dispatchesAreOrdered = (dispatches: readonly DispatchView[]): boolean =>
  dispatches.every(
    (dispatch, index) =>
      dispatch.ordinal === index + 1 &&
      (dispatch.state === "failed" || index === dispatches.length - 1),
  );

const stateMatchesDispatches = (task: {
  readonly dispatches: readonly DispatchView[];
  readonly failedDispatches: number;
  readonly state: string;
}): boolean => {
  const last = task.dispatches.at(-1);
  const failed = task.dispatches.filter(
    (dispatch) => dispatch.state === "failed",
  ).length;
  if (
    failed !== task.failedDispatches ||
    !dispatchesAreOrdered(task.dispatches)
  )
    return false;
  if (last?.state === "active") return task.state === "active";
  if (last?.state === "succeeded") return task.state === "succeeded";
  if (failed === MAX_RUN_LEDGER_FAILED_DISPATCHES)
    return task.state === "stopped";
  return task.state === "blocked" || task.state === "ready";
};

const taskFields = {
  clientKey: orchestrationTaskInputEffectSchema.fields.clientKey,
  createdAt: recordedAtEffectSchema,
  dependencyTaskIds: Schema.Array(id).check(
    Schema.isMaxLength(MAX_ORCHESTRATION_DIRECT_DEPENDENCIES),
  ),
  failedDispatches: Schema.Int.check(
    Schema.isBetween({ maximum: MAX_RUN_LEDGER_FAILED_DISPATCHES, minimum: 0 }),
  ),
  id,
  /** Advances with every dispatch and settlement; both compare it. */
  revision: runLedgerRevisionEffectSchema,
  runId: id,
  schemaVersion: Schema.Literal(RUN_LEDGER_SCHEMA_VERSION),
  state: runLedgerTaskStateEffectSchema,
  updatedAt: recordedAtEffectSchema,
};

const consistentTask = Schema.makeFilter(stateMatchesDispatches, {
  expected: "a Task whose state matches its dispatches",
});

export const runLedgerTaskSummaryEffectSchema = Schema.Struct({
  ...taskFields,
  dispatches: Schema.Array(runLedgerDispatchSummaryEffectSchema).check(
    Schema.isMaxLength(MAX_RUN_LEDGER_FAILED_DISPATCHES),
  ),
}).check(consistentTask);

export const runLedgerTaskEffectSchema = Schema.Struct({
  ...taskFields,
  dispatches: Schema.Array(runLedgerDispatchEffectSchema).check(
    Schema.isMaxLength(MAX_RUN_LEDGER_FAILED_DISPATCHES),
  ),
  objective: orchestrationTaskInputEffectSchema.fields.objective,
}).check(consistentTask);

const taskCountsEffectSchema = Schema.Struct({
  active: countEffectSchema,
  blocked: countEffectSchema,
  ready: countEffectSchema,
  stopped: countEffectSchema,
  succeeded: countEffectSchema,
});

const runStateMatchesCounts = (run: {
  readonly state: string;
  readonly taskCounts: typeof taskCountsEffectSchema.Type;
}): boolean => {
  const { active, blocked, ready, stopped, succeeded } = run.taskCounts;
  const total = active + blocked + ready + stopped + succeeded;
  if (total < 1 || total > MAX_ORCHESTRATION_TASKS_PER_RUN) return false;
  if (succeeded === total) return run.state === "succeeded";
  if (ready === 0 && active === 0) return run.state === "blocked";
  return run.state === "open";
};

/** A Run whose dispatches are executor Session turns; counts derive its state. */
export const runLedgerRunEffectSchema = Schema.Struct({
  createdAt: recordedAtEffectSchema,
  id,
  schemaVersion: Schema.Literal(RUN_LEDGER_SCHEMA_VERSION),
  state: Schema.Literals(["open", "blocked", "succeeded"]),
  taskCounts: taskCountsEffectSchema,
  workspaceId: id,
}).check(
  Schema.makeFilter(runStateMatchesCounts, {
    expected: "a Run state that matches its Task counts",
  }),
);

export const runLedgerCreateParametersEffectSchema = Schema.Struct({
  commandId: id,
  tasks: Schema.Array(orchestrationTaskInputEffectSchema).check(
    Schema.isBetweenLength(1, MAX_ORCHESTRATION_TASKS_PER_RUN),
    Schema.makeFilter(isValidOrchestrationTaskSetProjection, {
      expected:
        "an acyclic Task graph of unique keys within the orchestration bounds",
    }),
  ),
  workspaceId: id,
});
export const runLedgerListParametersEffectSchema = Schema.Struct({
  afterCursor: Schema.optional(id),
  limit: Schema.Int.check(
    Schema.isBetween({ maximum: MAX_RUN_LEDGER_LIST_PAGE_SIZE, minimum: 1 }),
  ),
  workspaceId: id,
});
export const runLedgerTaskListParametersEffectSchema = Schema.Struct({
  /** Lists the Tasks a dispatch accepts now and no others. */
  ready: Schema.optional(Schema.Literal(true)),
  runId: id,
});
export const runLedgerTaskShowParametersEffectSchema = Schema.Struct({
  runId: id,
  taskId: id,
});
export const runLedgerTaskDispatchParametersEffectSchema = Schema.Struct({
  commandId: id,
  expectedSessionRevision: runLedgerRevisionEffectSchema,
  expectedTaskRevision: runLedgerRevisionEffectSchema,
  runId: id,
  sessionId: id,
  taskId: id,
});
export const runLedgerTaskSettleParametersEffectSchema = Schema.Struct({
  commandId: id,
  evidence: runLedgerEvidenceEffectSchema,
  expectedTaskRevision: runLedgerRevisionEffectSchema,
  outcome: runLedgerOutcomeEffectSchema,
  runId: id,
  sessionId: id,
  taskId: id,
  /** A later turn of the same Session; defaults to the dispatched turn. */
  turnId: Schema.optional(id),
});

export const runLedgerRequestEffectSchema = Schema.Union([
  Schema.Struct({
    method: Schema.Literal("run.ledger.create"),
    parameters: runLedgerCreateParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("run.ledger.list"),
    parameters: runLedgerListParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("run.ledger.task.dispatch"),
    parameters: runLedgerTaskDispatchParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("run.ledger.task.list"),
    parameters: runLedgerTaskListParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("run.ledger.task.settle"),
    parameters: runLedgerTaskSettleParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("run.ledger.task.show"),
    parameters: runLedgerTaskShowParametersEffectSchema,
  }),
]);
