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
import * as Effect from "effect/Effect";

import {
  type CliNodeEffect,
  type CliNodeOperations,
  commandIdentifier,
} from "../local-node/index.js";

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

const planExecutionRelocation =
  (node: CliNodeOperations) =>
  (
    input: PlanExecutionRelocationInput,
  ): CliNodeEffect<ExecutionRelocationPlanResult> =>
    node.runValidatedNodeOperation(
      { ...input, targetProfileId: LOCAL_HOST_PROFILE_ID },
      executionRelocationPlanParametersSchema,
      (client, parameters, options) =>
        client.planExecutionRelocation(parameters, options),
    );

const applyExecutionRelocation =
  (node: CliNodeOperations) =>
  (
    input: ApplyExecutionRelocationInput,
  ): CliNodeEffect<ExecutionRelocationApplyResult> => {
    return Effect.flatMap(commandIdentifier(input.commandId), (commandId) => {
      return node.runValidatedNodeOperation(
        { ...input, commandId },
        executionRelocationApplyParametersSchema,
        (client, parameters, options) =>
          client.applyExecutionRelocation(parameters, options),
        { commandId },
      );
    });
  };

const showExecutionRelocation =
  (node: CliNodeOperations) =>
  (relocationId: string): CliNodeEffect<ExecutionRelocationShowResult> =>
    node.runValidatedNodeOperation(
      { relocationId },
      executionRelocationShowParametersSchema,
      (client, parameters, options) =>
        client.showExecutionRelocation(parameters, options),
    );

const reconcileExecutionRelocation =
  (node: CliNodeOperations) =>
  (
    input: ReconcileExecutionRelocationInput,
  ): CliNodeEffect<ExecutionRelocationReconcileResult> => {
    return Effect.flatMap(commandIdentifier(input.commandId), (commandId) => {
      return node.runValidatedNodeOperation(
        { ...input, commandId },
        executionRelocationReconcileParametersSchema,
        (client, parameters, options) =>
          client.reconcileExecutionRelocation(parameters, options),
        { commandId },
      );
    });
  };

export const makeRelocateClient = (node: CliNodeOperations) => ({
  applyExecutionRelocation: applyExecutionRelocation(node),
  planExecutionRelocation: planExecutionRelocation(node),
  reconcileExecutionRelocation: reconcileExecutionRelocation(node),
  showExecutionRelocation: showExecutionRelocation(node),
});
