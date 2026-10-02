import type {
  RunLedgerCreateParameters,
  RunLedgerCreateResult,
  RunLedgerListParameters,
  RunLedgerListResult,
  RunLedgerTaskDispatchParameters,
  RunLedgerTaskDispatchResult,
  RunLedgerTaskListParameters,
  RunLedgerTaskListResult,
  RunLedgerTaskSettleParameters,
  RunLedgerTaskSettleResult,
  RunLedgerTaskShowParameters,
  RunLedgerTaskShowResult,
} from "@maiaos/protocol";

import type { LocalNodeRequestOptions } from "../request/index.js";

export type RunLedgerClient = {
  readonly createRunLedger: (
    parameters: RunLedgerCreateParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<RunLedgerCreateResult>;
  readonly dispatchRunLedgerTask: (
    parameters: RunLedgerTaskDispatchParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<RunLedgerTaskDispatchResult>;
  readonly listRunLedgers: (
    parameters: RunLedgerListParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<RunLedgerListResult>;
  readonly listRunLedgerTasks: (
    parameters: RunLedgerTaskListParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<RunLedgerTaskListResult>;
  readonly settleRunLedgerTask: (
    parameters: RunLedgerTaskSettleParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<RunLedgerTaskSettleResult>;
  readonly showRunLedgerTask: (
    parameters: RunLedgerTaskShowParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<RunLedgerTaskShowResult>;
};

export {
  MAX_RUN_LEDGER_EVIDENCE_BYTES,
  MAX_RUN_LEDGER_FAILED_DISPATCHES,
  MAX_RUN_LEDGER_LIST_PAGE_SIZE,
  RUN_LEDGER_ERROR_CODES,
  RUN_LEDGER_SCHEMA_VERSION,
  type RunLedgerCreateParameters,
  runLedgerCreateParametersSchema,
  type RunLedgerCreateResult,
  runLedgerCreateResultSchema,
  type RunLedgerDispatch,
  type RunLedgerDispatchSummary,
  type RunLedgerErrorCode,
  type RunLedgerListParameters,
  runLedgerListParametersSchema,
  type RunLedgerListResult,
  runLedgerListResultSchema,
  type RunLedgerRun,
  type RunLedgerTask,
  type RunLedgerTaskDispatchParameters,
  runLedgerTaskDispatchParametersSchema,
  type RunLedgerTaskDispatchResult,
  runLedgerTaskDispatchResultSchema,
  type RunLedgerTaskListParameters,
  runLedgerTaskListParametersSchema,
  type RunLedgerTaskListResult,
  runLedgerTaskListResultSchema,
  type RunLedgerTaskSettleParameters,
  runLedgerTaskSettleParametersSchema,
  type RunLedgerTaskSettleResult,
  runLedgerTaskSettleResultSchema,
  type RunLedgerTaskShowParameters,
  runLedgerTaskShowParametersSchema,
  type RunLedgerTaskShowResult,
  runLedgerTaskShowResultSchema,
  type RunLedgerTaskSummary,
} from "@maiaos/protocol";
