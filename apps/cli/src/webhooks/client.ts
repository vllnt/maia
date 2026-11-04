import {
  type WebhooksChangeConfirmParameters,
  webhooksChangeConfirmParametersSchema,
  type WebhooksChangePreviewParameters,
  webhooksChangePreviewParametersSchema,
  type WebhooksDeliveriesParameters,
  webhooksDeliveriesParametersSchema,
  type WebhooksListParameters,
  webhooksListParametersSchema,
} from "@maiaos/sdk";

import type { CliNodeOperations } from "../local-node/index.js";

/**
 * Outbound webhooks: two reads, and a change a person previews, then
 * confirms; the confirmation carries its command ID, so an unknown outcome
 * names what to reconcile.
 */
export const makeWebhooksClient = (node: CliNodeOperations) => ({
  confirmWebhookChange: (input: WebhooksChangeConfirmParameters) =>
    node.runValidatedNodeOperation(
      input,
      webhooksChangeConfirmParametersSchema,
      (client, parameters, options) =>
        client.confirmWebhookChange(parameters, options),
      { commandId: input.commandId },
    ),
  listWebhookDeliveries: (input: WebhooksDeliveriesParameters) =>
    node.runValidatedNodeOperation(
      input,
      webhooksDeliveriesParametersSchema,
      (client, parameters, options) =>
        client.listWebhookDeliveries(parameters, options),
    ),
  listWebhooks: (input: WebhooksListParameters) =>
    node.runValidatedNodeOperation(
      input,
      webhooksListParametersSchema,
      (client, parameters, options) => client.listWebhooks(parameters, options),
    ),
  previewWebhookChange: (input: WebhooksChangePreviewParameters) =>
    node.runValidatedNodeOperation(
      input,
      webhooksChangePreviewParametersSchema,
      (client, parameters, options) =>
        client.previewWebhookChange(parameters, options),
    ),
});

export type WebhooksCliDependencies = ReturnType<typeof makeWebhooksClient>;
