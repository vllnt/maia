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
import {
  executionRelocationApplyResultSchema,
  executionRelocationPlanResultSchema,
  executionRelocationReconcileResultSchema,
  executionRelocationShowResultSchema,
} from "@maiaos/protocol/execution-candidate";

import type {
  LocalNodeRequester,
  LocalNodeRequestOptions,
} from "./request-options.js";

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

export const makeExecutionRelocationClient = (
  request: LocalNodeRequester,
): ExecutionRelocationClient => ({
  applyExecutionRelocation: (parameters, options) =>
    request(
      { method: "execution.relocation.apply", parameters },
      executionRelocationApplyResultSchema,
      options,
    ),
  planExecutionRelocation: (parameters, options) =>
    request(
      { method: "execution.relocation.plan", parameters },
      executionRelocationPlanResultSchema,
      options,
    ),
  reconcileExecutionRelocation: (parameters, options) =>
    request(
      { method: "execution.relocation.reconcile", parameters },
      executionRelocationReconcileResultSchema,
      options,
    ),
  showExecutionRelocation: (parameters, options) =>
    request(
      { method: "execution.relocation.show", parameters },
      executionRelocationShowResultSchema,
      options,
    ),
});
