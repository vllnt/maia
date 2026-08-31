import type {
  ExecutionRelocationApplyResult,
  ExecutionRelocationPlanResult,
  ExecutionRelocationReconcileResult,
  ExecutionRelocationShowResult,
} from "@maiaos/sdk";
import {
  executionRelocationApplyParametersSchema,
  executionRelocationPlanParametersSchema,
  executionRelocationReconcileParametersSchema,
  executionRelocationShowParametersSchema,
  LOCAL_HOST_PROFILE_ID,
} from "@maiaos/sdk";

import {
  type CliNodeResult,
  newCliIdentifier,
  runValidatedNodeOperation,
} from "../local-node/client.js";

export type PlanExecutionRelocationInput = {
  readonly expectedFencingEpoch: string;
  readonly expectedPlacementRevision: string;
  readonly expectedSessionRevision: string;
  readonly sessionId: string;
};

export type ApplyExecutionRelocationInput = PlanExecutionRelocationInput & {
  readonly commandId?: string;
  readonly planDigest: string;
  readonly planId: string;
};

export type ReconcileExecutionRelocationInput = {
  readonly commandId?: string;
  readonly expectedOperationRevision: string;
  readonly relocationId: string;
};

export const planExecutionRelocation = (
  input: PlanExecutionRelocationInput,
): Promise<CliNodeResult<ExecutionRelocationPlanResult>> =>
  runValidatedNodeOperation(
    { ...input, targetProfileId: LOCAL_HOST_PROFILE_ID },
    executionRelocationPlanParametersSchema,
    (client, parameters, options) =>
      client.planExecutionRelocation(parameters, options),
  );

export const applyExecutionRelocation = (
  input: ApplyExecutionRelocationInput,
): Promise<CliNodeResult<ExecutionRelocationApplyResult>> => {
  const commandId = input.commandId ?? newCliIdentifier("command");
  return runValidatedNodeOperation(
    { ...input, commandId },
    executionRelocationApplyParametersSchema,
    (client, parameters, options) =>
      client.applyExecutionRelocation(parameters, options),
    { commandId },
  );
};

export const showExecutionRelocation = (
  relocationId: string,
): Promise<CliNodeResult<ExecutionRelocationShowResult>> =>
  runValidatedNodeOperation(
    { relocationId },
    executionRelocationShowParametersSchema,
    (client, parameters, options) =>
      client.showExecutionRelocation(parameters, options),
  );

export const reconcileExecutionRelocation = (
  input: ReconcileExecutionRelocationInput,
): Promise<CliNodeResult<ExecutionRelocationReconcileResult>> => {
  const commandId = input.commandId ?? newCliIdentifier("command");
  return runValidatedNodeOperation(
    { ...input, commandId },
    executionRelocationReconcileParametersSchema,
    (client, parameters, options) =>
      client.reconcileExecutionRelocation(parameters, options),
    { commandId },
  );
};
