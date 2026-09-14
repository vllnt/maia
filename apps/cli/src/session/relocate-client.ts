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
  type CliNodeOperations,
  type CliNodeResult,
  makeCliNodeOperations,
  newCliIdentifier,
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

// eslint-disable-next-line max-lines-per-function -- Mechanical binding keeps every Node operation on one explicit invocation connector.
export const makeRelocateClient = (node: CliNodeOperations) => {
  const planExecutionRelocation = (
    input: PlanExecutionRelocationInput,
  ): Promise<CliNodeResult<ExecutionRelocationPlanResult>> =>
    node.runValidatedNodeOperation(
      { ...input, targetProfileId: LOCAL_HOST_PROFILE_ID },
      executionRelocationPlanParametersSchema,
      (client, parameters, options) =>
        client.planExecutionRelocation(parameters, options),
    );

  const applyExecutionRelocation = (
    input: ApplyExecutionRelocationInput,
  ): Promise<CliNodeResult<ExecutionRelocationApplyResult>> => {
    const commandId = input.commandId ?? newCliIdentifier("command");
    return node.runValidatedNodeOperation(
      { ...input, commandId },
      executionRelocationApplyParametersSchema,
      (client, parameters, options) =>
        client.applyExecutionRelocation(parameters, options),
      { commandId },
    );
  };

  const showExecutionRelocation = (
    relocationId: string,
  ): Promise<CliNodeResult<ExecutionRelocationShowResult>> =>
    node.runValidatedNodeOperation(
      { relocationId },
      executionRelocationShowParametersSchema,
      (client, parameters, options) =>
        client.showExecutionRelocation(parameters, options),
    );

  const reconcileExecutionRelocation = (
    input: ReconcileExecutionRelocationInput,
  ): Promise<CliNodeResult<ExecutionRelocationReconcileResult>> => {
    const commandId = input.commandId ?? newCliIdentifier("command");
    return node.runValidatedNodeOperation(
      { ...input, commandId },
      executionRelocationReconcileParametersSchema,
      (client, parameters, options) =>
        client.reconcileExecutionRelocation(parameters, options),
      { commandId },
    );
  };

  return {
    applyExecutionRelocation,
    planExecutionRelocation,
    reconcileExecutionRelocation,
    showExecutionRelocation,
  };
};

export const {
  applyExecutionRelocation,
  planExecutionRelocation,
  reconcileExecutionRelocation,
  showExecutionRelocation,
} = makeRelocateClient(makeCliNodeOperations());
