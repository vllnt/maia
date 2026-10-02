import { makeEffectRuntimeSchema } from "../runtime-schema/effect-schema.js";
import type { InferRuntimeSchema } from "../runtime-schema/index.js";

import {
  MAX_RUN_LEDGER_EVIDENCE_BYTES as maximumEvidenceBytes,
  MAX_RUN_LEDGER_FAILED_DISPATCHES as maximumFailedDispatches,
  MAX_RUN_LEDGER_LIST_PAGE_SIZE as maximumPageSize,
  RUN_LEDGER_SCHEMA_VERSION as schemaVersion,
  runLedgerCreateParametersEffectSchema,
  runLedgerDispatchEffectSchema,
  runLedgerDispatchSummaryEffectSchema,
  runLedgerListParametersEffectSchema,
  runLedgerRunEffectSchema,
  runLedgerTaskDispatchParametersEffectSchema,
  runLedgerTaskEffectSchema,
  runLedgerTaskListParametersEffectSchema,
  runLedgerTaskSettleParametersEffectSchema,
  runLedgerTaskShowParametersEffectSchema,
  runLedgerTaskSummaryEffectSchema,
} from "./request-effect-schema.js";
import {
  RUN_LEDGER_AGGREGATE_TYPE as runAggregateType,
  RUN_LEDGER_TASK_AGGREGATE_TYPE as taskAggregateType,
  runLedgerCreateResultEffectSchema,
  runLedgerListResultEffectSchema,
  runLedgerTaskDispatchResultEffectSchema,
  runLedgerTaskListResultEffectSchema,
  runLedgerTaskSettleResultEffectSchema,
  runLedgerTaskShowResultEffectSchema,
} from "./result-effect-schema.js";

/** Typed failures a coordinator can branch on. */
export const RUN_LEDGER_ERROR_CODES = [
  "run_task_not_active",
  "run_task_not_ready",
  "run_turn_unsettled",
] as const;
export type RunLedgerErrorCode = (typeof RUN_LEDGER_ERROR_CODES)[number];

const make = makeEffectRuntimeSchema;

export const runLedgerRunSchema = make(runLedgerRunEffectSchema);
export type RunLedgerRun = InferRuntimeSchema<typeof runLedgerRunSchema>;
export const runLedgerTaskSummarySchema = make(
  runLedgerTaskSummaryEffectSchema,
);
export type RunLedgerTaskSummary = InferRuntimeSchema<
  typeof runLedgerTaskSummarySchema
>;
export const runLedgerTaskSchema = make(runLedgerTaskEffectSchema);
export type RunLedgerTask = InferRuntimeSchema<typeof runLedgerTaskSchema>;
export const runLedgerDispatchSummarySchema = make(
  runLedgerDispatchSummaryEffectSchema,
);
export type RunLedgerDispatchSummary = InferRuntimeSchema<
  typeof runLedgerDispatchSummarySchema
>;
export const runLedgerDispatchSchema = make(runLedgerDispatchEffectSchema);
export type RunLedgerDispatch = InferRuntimeSchema<
  typeof runLedgerDispatchSchema
>;

export const runLedgerCreateParametersSchema = make(
  runLedgerCreateParametersEffectSchema,
);
export type RunLedgerCreateParameters = InferRuntimeSchema<
  typeof runLedgerCreateParametersSchema
>;
export const runLedgerListParametersSchema = make(
  runLedgerListParametersEffectSchema,
);
export type RunLedgerListParameters = InferRuntimeSchema<
  typeof runLedgerListParametersSchema
>;
export const runLedgerTaskListParametersSchema = make(
  runLedgerTaskListParametersEffectSchema,
);
export type RunLedgerTaskListParameters = InferRuntimeSchema<
  typeof runLedgerTaskListParametersSchema
>;
export const runLedgerTaskShowParametersSchema = make(
  runLedgerTaskShowParametersEffectSchema,
);
export type RunLedgerTaskShowParameters = InferRuntimeSchema<
  typeof runLedgerTaskShowParametersSchema
>;
export const runLedgerTaskDispatchParametersSchema = make(
  runLedgerTaskDispatchParametersEffectSchema,
);
export type RunLedgerTaskDispatchParameters = InferRuntimeSchema<
  typeof runLedgerTaskDispatchParametersSchema
>;
export const runLedgerTaskSettleParametersSchema = make(
  runLedgerTaskSettleParametersEffectSchema,
);
export type RunLedgerTaskSettleParameters = InferRuntimeSchema<
  typeof runLedgerTaskSettleParametersSchema
>;

export const runLedgerCreateResultSchema = make(
  runLedgerCreateResultEffectSchema,
);
export type RunLedgerCreateResult = InferRuntimeSchema<
  typeof runLedgerCreateResultSchema
>;
export const runLedgerListResultSchema = make(runLedgerListResultEffectSchema);
export type RunLedgerListResult = InferRuntimeSchema<
  typeof runLedgerListResultSchema
>;
export const runLedgerTaskListResultSchema = make(
  runLedgerTaskListResultEffectSchema,
);
export type RunLedgerTaskListResult = InferRuntimeSchema<
  typeof runLedgerTaskListResultSchema
>;
export const runLedgerTaskShowResultSchema = make(
  runLedgerTaskShowResultEffectSchema,
);
export type RunLedgerTaskShowResult = InferRuntimeSchema<
  typeof runLedgerTaskShowResultSchema
>;
export const runLedgerTaskDispatchResultSchema = make(
  runLedgerTaskDispatchResultEffectSchema,
);
export type RunLedgerTaskDispatchResult = InferRuntimeSchema<
  typeof runLedgerTaskDispatchResultSchema
>;
export const runLedgerTaskSettleResultSchema = make(
  runLedgerTaskSettleResultEffectSchema,
);
export type RunLedgerTaskSettleResult = InferRuntimeSchema<
  typeof runLedgerTaskSettleResultSchema
>;

// Keep public declarations independent of the private Effect schema module.
export const RUN_LEDGER_SCHEMA_VERSION: "maia.run-ledger/v1" = schemaVersion;
export const RUN_LEDGER_AGGREGATE_TYPE: "run_ledger" = runAggregateType;
export const RUN_LEDGER_TASK_AGGREGATE_TYPE: "run_ledger_task" =
  taskAggregateType;
export const MAX_RUN_LEDGER_FAILED_DISPATCHES: number = maximumFailedDispatches;
export const MAX_RUN_LEDGER_EVIDENCE_BYTES: number = maximumEvidenceBytes;
export const MAX_RUN_LEDGER_LIST_PAGE_SIZE: number = maximumPageSize;
