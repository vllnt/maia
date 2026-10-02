import * as Schema from "effect/Schema";

import { commandReceiptEffectSchema } from "../command-receipt/effect-schema.js";
import { protocolIdentifierEffectSchema as id } from "../envelope/effect-schema.js";
import { MAX_ORCHESTRATION_TASKS_PER_RUN } from "../orchestration/index.js";
import { turnEffectSchema } from "../turn/effect-schema.js";

import {
  MAX_RUN_LEDGER_LIST_PAGE_SIZE,
  runLedgerDispatchSummaryEffectSchema,
  runLedgerRunEffectSchema,
  runLedgerTaskEffectSchema,
  runLedgerTaskSummaryEffectSchema,
} from "./request-effect-schema.js";

/** Receipt target types: creation targets the Run, dispatch and settle the Task. */
export const RUN_LEDGER_AGGREGATE_TYPE = "run_ledger";
export const RUN_LEDGER_TASK_AGGREGATE_TYPE = "run_ledger_task";

const mutation = {
  commandId: id,
  delivery: Schema.Literals(["duplicate", "new"]),
  receipt: commandReceiptEffectSchema,
};

type ReceiptView = typeof commandReceiptEffectSchema.Type;
const receiptBinds = (
  value: {
    readonly commandId: string;
    readonly method: string;
    readonly receipt: ReceiptView;
  },
  target: { readonly id: string; readonly type: string },
  revision: string,
): boolean =>
  value.receipt.commandId === value.commandId &&
  value.receipt.method === value.method &&
  value.receipt.target.type === target.type &&
  value.receipt.target.id === target.id &&
  value.receipt.aggregateRevision === revision;

const tasksBelongToRun = (
  run: typeof runLedgerRunEffectSchema.Type,
  tasks: readonly { readonly id: string; readonly runId: string }[],
): boolean =>
  tasks.every((task) => task.runId === run.id) &&
  new Set(tasks.map((task) => task.id)).size === tasks.length;

export const runLedgerCreateResultEffectSchema = Schema.Struct({
  ...mutation,
  method: Schema.Literal("run.ledger.create"),
  run: runLedgerRunEffectSchema,
  tasks: Schema.Array(runLedgerTaskSummaryEffectSchema).check(
    Schema.isBetweenLength(1, MAX_ORCHESTRATION_TASKS_PER_RUN),
  ),
}).check(
  Schema.makeFilter(
    (value) =>
      receiptBinds(
        value,
        { id: value.run.id, type: RUN_LEDGER_AGGREGATE_TYPE },
        "1",
      ) &&
      tasksBelongToRun(value.run, value.tasks) &&
      value.tasks.every(
        (task) => task.revision === "1" && task.dispatches.length === 0,
      ),
    { expected: "a new Run with undispatched Tasks bound to its receipt" },
  ),
);

export const runLedgerListResultEffectSchema = Schema.Struct({
  items: Schema.Array(runLedgerRunEffectSchema).check(
    Schema.isMaxLength(MAX_RUN_LEDGER_LIST_PAGE_SIZE),
  ),
  method: Schema.Literal("run.ledger.list"),
  nextCursor: Schema.optional(id),
}).check(
  Schema.makeFilter(
    (value) =>
      new Set(value.items.map((run) => run.workspaceId)).size <= 1 &&
      (value.nextCursor === undefined || value.items.length > 0),
    { expected: "Runs of one Workspace and a cursor only after items" },
  ),
);

export const runLedgerTaskListResultEffectSchema = Schema.Struct({
  items: Schema.Array(runLedgerTaskSummaryEffectSchema).check(
    Schema.isMaxLength(MAX_ORCHESTRATION_TASKS_PER_RUN),
  ),
  method: Schema.Literal("run.ledger.task.list"),
  run: runLedgerRunEffectSchema,
}).check(
  Schema.makeFilter((value) => tasksBelongToRun(value.run, value.items), {
    expected: "Tasks of the listed Run",
  }),
);

export const runLedgerTaskShowResultEffectSchema = Schema.Struct({
  method: Schema.Literal("run.ledger.task.show"),
  task: runLedgerTaskEffectSchema,
});

export const runLedgerTaskDispatchResultEffectSchema = Schema.Struct({
  ...mutation,
  dispatch: runLedgerDispatchSummaryEffectSchema,
  method: Schema.Literal("run.ledger.task.dispatch"),
  task: runLedgerTaskSummaryEffectSchema,
  turn: turnEffectSchema,
}).check(
  Schema.makeFilter(
    (value) =>
      receiptBinds(
        value,
        { id: value.task.id, type: RUN_LEDGER_TASK_AGGREGATE_TYPE },
        value.task.revision,
      ) &&
      value.task.state === "active" &&
      value.task.dispatches.at(-1)?.id === value.dispatch.id &&
      value.dispatch.state === "active" &&
      value.dispatch.turnId === value.turn.id &&
      value.dispatch.sessionId === value.turn.sessionId,
    { expected: "an active dispatch whose turn and receipt match its Task" },
  ),
);

export const runLedgerTaskSettleResultEffectSchema = Schema.Struct({
  ...mutation,
  method: Schema.Literal("run.ledger.task.settle"),
  task: runLedgerTaskEffectSchema,
}).check(
  Schema.makeFilter(
    (value) =>
      receiptBinds(
        value,
        { id: value.task.id, type: RUN_LEDGER_TASK_AGGREGATE_TYPE },
        value.task.revision,
      ) && value.task.dispatches.at(-1)?.state !== "active",
    { expected: "a settled dispatch bound to its Task receipt" },
  ),
);

export const runLedgerResultEffectSchema = Schema.Union([
  runLedgerCreateResultEffectSchema,
  runLedgerListResultEffectSchema,
  runLedgerTaskDispatchResultEffectSchema,
  runLedgerTaskListResultEffectSchema,
  runLedgerTaskSettleResultEffectSchema,
  runLedgerTaskShowResultEffectSchema,
]);
