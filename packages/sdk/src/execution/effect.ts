import {
  executionRelocationApplyResultSchema,
  executionRelocationPlanResultSchema,
  executionRelocationReconcileResultSchema,
  executionRelocationShowResultSchema,
} from "@maiaos/protocol/execution-candidate";

import type {
  EffectClient,
  LocalNodeEffectRequester,
} from "../request/effect.js";

import type { ExecutionRelocationClient } from "./relocation.js";

export const makeExecutionRelocationOperations = <TError>(
  request: LocalNodeEffectRequester<TError>,
): EffectClient<ExecutionRelocationClient, TError> => ({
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
