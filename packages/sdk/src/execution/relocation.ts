import type {
  ExecutionRelocationApplyParameters,
  ExecutionRelocationApplyResult,
  ExecutionRelocationPlanParameters,
  ExecutionRelocationPlanResult,
  ExecutionRelocationReconcileParameters,
  ExecutionRelocationReconcileResult,
  ExecutionRelocationShowParameters,
  ExecutionRelocationShowResult,
} from "@maiaos/protocol/execution-candidate";

import type { LocalNodeRequestOptions } from "../request/index.js";

export type ExecutionRelocationClient = {
  readonly applyExecutionRelocation: (
    parameters: ExecutionRelocationApplyParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<ExecutionRelocationApplyResult>;
  readonly planExecutionRelocation: (
    parameters: ExecutionRelocationPlanParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<ExecutionRelocationPlanResult>;
  readonly reconcileExecutionRelocation: (
    parameters: ExecutionRelocationReconcileParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<ExecutionRelocationReconcileResult>;
  readonly showExecutionRelocation: (
    parameters: ExecutionRelocationShowParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<ExecutionRelocationShowResult>;
};
