import {
  triggerCancelParametersSchema,
  triggerCreateParametersSchema,
  triggerListParametersSchema,
  triggerShowParametersSchema,
} from "@maiaos/sdk";

import type { CliNodeOperations } from "../local-node/index.js";

/**
 * A Session's triggers through the public SDK, from the parameters as the
 * person typed them; the SDK schema checks each before the request leaves.
 * A create and a cancel carry their command ID, so an unknown outcome names
 * what to reconcile.
 */
const makeTriggerChanges = (node: CliNodeOperations) => ({
  cancelTriggers: (input: {
    readonly commandId: string;
    readonly triggerIds: readonly string[];
  }) =>
    node.runValidatedNodeOperation(
      input,
      triggerCancelParametersSchema,
      (client, parameters, options) =>
        client.cancelTriggers(parameters, options),
      { commandId: input.commandId },
    ),
  createTrigger: (
    input: Readonly<Record<string, unknown>> & { readonly commandId: string },
  ) =>
    node.runValidatedNodeOperation(
      input,
      triggerCreateParametersSchema,
      (client, parameters, options) =>
        client.createTrigger(parameters, options),
      { commandId: input.commandId },
    ),
});

/** The reads: the triggers of one Session, one Project or the Node, and one trigger. */
const makeTriggerReads = (node: CliNodeOperations) => ({
  listTriggers: (input: Readonly<Record<string, unknown>>) =>
    node.runValidatedNodeOperation(
      input,
      triggerListParametersSchema,
      (client, parameters, options) => client.listTriggers(parameters, options),
    ),
  showTrigger: (input: { readonly triggerId: string }) =>
    node.runValidatedNodeOperation(
      input,
      triggerShowParametersSchema,
      (client, parameters, options) => client.showTrigger(parameters, options),
    ),
});

export const makeTriggerCliClient = (node: CliNodeOperations) => ({
  ...makeTriggerChanges(node),
  ...makeTriggerReads(node),
});

export type TriggerCliDependencies = ReturnType<typeof makeTriggerCliClient>;
