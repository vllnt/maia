import {
  type GoalClearParameters,
  goalClearParametersSchema,
  type GoalSetParameters,
  goalSetParametersSchema,
  type GoalShowParameters,
  goalShowParametersSchema,
  type GoalUpdateParameters,
  goalUpdateParametersSchema,
} from "@maiaos/sdk";

import type { CliNodeOperations } from "../local-node/index.js";

/**
 * A Session's goal through the public SDK. A change carries its command ID,
 * so an unknown outcome names what to reconcile.
 */
export const makeGoalCliClient = (node: CliNodeOperations) => ({
  clearGoal: (input: GoalClearParameters) =>
    node.runValidatedNodeOperation(
      input,
      goalClearParametersSchema,
      (client, parameters, options) => client.clearGoal(parameters, options),
      { commandId: input.commandId },
    ),
  setGoal: (input: GoalSetParameters) =>
    node.runValidatedNodeOperation(
      input,
      goalSetParametersSchema,
      (client, parameters, options) => client.setGoal(parameters, options),
      { commandId: input.commandId },
    ),
  showGoal: (input: GoalShowParameters) =>
    node.runValidatedNodeOperation(
      input,
      goalShowParametersSchema,
      (client, parameters, options) => client.showGoal(parameters, options),
    ),
  updateGoal: (input: GoalUpdateParameters) =>
    node.runValidatedNodeOperation(
      input,
      goalUpdateParametersSchema,
      (client, parameters, options) => client.updateGoal(parameters, options),
      { commandId: input.commandId },
    ),
});

export type GoalCliDependencies = ReturnType<typeof makeGoalCliClient>;
