import {
  type GoalClearParameters,
  goalClearParametersSchema,
  type GoalListParameters,
  goalListParametersSchema,
  type GoalMarkParameters,
  goalMarkParametersSchema,
  type GoalSetParameters,
  goalSetParametersSchema,
  type GoalShowParameters,
  goalShowParametersSchema,
  type GoalTransitionParameters,
  goalTransitionParametersSchema,
  type GoalUpdateParameters,
  goalUpdateParametersSchema,
  type LocalNodeClient,
} from "@maiaos/sdk";

import type { CliNodeOperations } from "../local-node/index.js";

/** A move as the person typed it; the SDK schema checks the state before the request leaves. */
type GoalTransitionInput = Omit<GoalTransitionParameters, "state"> & {
  readonly state: string;
};

/** A list as the person typed it; the SDK schema checks the state before the request leaves. */
type GoalListInput = Omit<GoalListParameters, "state"> & {
  readonly state?: string;
};

/**
 * A Session's goal through the public SDK. A change carries its command ID,
 * so an unknown outcome names what to reconcile.
 */
/** The definition-of-done mark and the state move, each a change with its command ID. */
const makeGoalProgressClient = (node: CliNodeOperations) => ({
  markGoal: (input: GoalMarkParameters) =>
    node.runValidatedNodeOperation(
      input,
      goalMarkParametersSchema,
      (client, parameters, options) => client.markGoal(parameters, options),
      { commandId: input.commandId },
    ),
  transitionGoal: (input: GoalTransitionInput) =>
    node.runValidatedNodeOperation(
      input,
      goalTransitionParametersSchema,
      (client, parameters, options) =>
        client.transitionGoal(parameters, options),
      { commandId: input.commandId },
    ),
});

/** The reads: one Session's goal, or the goals of a Project the caller may read. */
const makeGoalReadClient = (node: CliNodeOperations) => ({
  listGoals: (input: GoalListInput) =>
    node.runValidatedNodeOperation(
      input,
      goalListParametersSchema,
      (client, parameters, options) => client.listGoals(parameters, options),
    ),
  showGoal: (input: GoalShowParameters) =>
    node.runValidatedNodeOperation(
      input,
      goalShowParametersSchema,
      (client, parameters, options) => client.showGoal(parameters, options),
    ),
});

type PauseParameters<
  TName extends "confirmSessionPause" | "previewSessionPause",
> = Parameters<LocalNodeClient[TName]>[0];

/** A person's pause of a Session's goal: a preview at the revision read, then a confirmation. */
const makeGoalPauseClient = (node: CliNodeOperations) => ({
  confirmSessionPause: (input: PauseParameters<"confirmSessionPause">) =>
    node.runNodeClientOperation(
      (client, options) => client.confirmSessionPause(input, options),
      { commandId: input.commandId },
    ),
  previewSessionPause: (input: PauseParameters<"previewSessionPause">) =>
    node.runNodeClientOperation(
      (client, options) => client.previewSessionPause(input, options),
      { commandId: input.commandId },
    ),
});

export const makeGoalCliClient = (node: CliNodeOperations) => ({
  ...makeGoalProgressClient(node),
  ...makeGoalReadClient(node),
  ...makeGoalPauseClient(node),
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
  updateGoal: (input: GoalUpdateParameters) =>
    node.runValidatedNodeOperation(
      input,
      goalUpdateParametersSchema,
      (client, parameters, options) => client.updateGoal(parameters, options),
      { commandId: input.commandId },
    ),
});

export type GoalCliDependencies = ReturnType<typeof makeGoalCliClient>;
