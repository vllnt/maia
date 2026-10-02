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

import { fromPromiseRequester, toPromiseClient } from "../request/effect.js";
import type {
  LocalNodeRequester,
  LocalNodeRequestOptions,
} from "../request/index.js";

import { makeExecutionRelocationOperations } from "./effect.js";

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
): ExecutionRelocationClient =>
  toPromiseClient<ExecutionRelocationClient>(
    makeExecutionRelocationOperations(fromPromiseRequester(request)),
  );
