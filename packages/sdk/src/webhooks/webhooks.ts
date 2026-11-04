import type {
  WebhooksChangeConfirmParameters,
  WebhooksChangeConfirmResult,
  WebhooksChangePreviewParameters,
  WebhooksChangePreviewResult,
  WebhooksDeliveriesParameters,
  WebhooksDeliveriesResult,
  WebhooksListParameters,
  WebhooksListResult,
} from "@maiaos/protocol";

import type { LocalNodeRequestOptions } from "../request/index.js";

export type WebhooksClient = {
  readonly confirmWebhookChange: (
    parameters: WebhooksChangeConfirmParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<WebhooksChangeConfirmResult>;
  readonly listWebhookDeliveries: (
    parameters: WebhooksDeliveriesParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<WebhooksDeliveriesResult>;
  readonly listWebhooks: (
    parameters: WebhooksListParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<WebhooksListResult>;
  readonly previewWebhookChange: (
    parameters: WebhooksChangePreviewParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<WebhooksChangePreviewResult>;
};
