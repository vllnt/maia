import {
  type InboxListParameters,
  inboxListParametersSchema,
  type InboxRespondParameters,
  inboxRespondParametersSchema,
  type InboxSettleParameters,
  inboxSettleParametersSchema,
  type InboxShowParameters,
  inboxShowParametersSchema,
  type InboxSnoozeParameters,
  inboxSnoozeParametersSchema,
} from "@maiaos/sdk";

import type { CliNodeOperations } from "../local-node/index.js";

const readOperations = (node: CliNodeOperations) => ({
  listInbox: (input: InboxListParameters) =>
    node.runValidatedNodeOperation(
      input,
      inboxListParametersSchema,
      (client, parameters, options) => client.listInbox(parameters, options),
    ),
  showInboxItem: (input: InboxShowParameters) =>
    node.runValidatedNodeOperation(
      input,
      inboxShowParametersSchema,
      (client, parameters, options) =>
        client.showInboxItem(parameters, options),
    ),
});

/** Each change carries its command id, so an unknown outcome names what to reconcile. */
const changeOperations = (node: CliNodeOperations) => ({
  respondToInboxItem: (input: InboxRespondParameters) =>
    node.runValidatedNodeOperation(
      input,
      inboxRespondParametersSchema,
      (client, parameters, options) =>
        client.respondToInboxItem(parameters, options),
      { commandId: input.commandId },
    ),
  settleInboxItem: (input: InboxSettleParameters) =>
    node.runValidatedNodeOperation(
      input,
      inboxSettleParametersSchema,
      (client, parameters, options) =>
        client.settleInboxItem(parameters, options),
      { commandId: input.commandId },
    ),
  snoozeInboxItem: (input: InboxSnoozeParameters) =>
    node.runValidatedNodeOperation(
      input,
      inboxSnoozeParametersSchema,
      (client, parameters, options) =>
        client.snoozeInboxItem(parameters, options),
      { commandId: input.commandId },
    ),
});

// Extends the invocation-owned CliNodeDiscovery Effect layer and SDK boundary.
export const makeInboxClient = (node: CliNodeOperations) => ({
  ...readOperations(node),
  ...changeOperations(node),
});
export type InboxCliDependencies = ReturnType<typeof makeInboxClient>;
