import {
  type LocalNodeRequestPayload,
  localNodeRequestPayloadSchema,
  type LocalNodeSuccessResult,
  localNodeSuccessResultSchema,
} from "@maiaos/protocol";

export type WebhooksRequest = Extract<
  LocalNodeRequestPayload,
  { method: `webhooks.${string}` }
>;
export type WebhooksResult = Extract<
  LocalNodeSuccessResult,
  { method: `webhooks.${string}` }
>;

export const isWebhooksRequest = (
  request: LocalNodeRequestPayload,
): request is WebhooksRequest => request.method.startsWith("webhooks.");

export const parseWebhooksRequest = (raw: unknown): WebhooksRequest => {
  const value = localNodeRequestPayloadSchema.parse(raw);
  if (!isWebhooksRequest(value))
    throw new TypeError("Expected a webhooks request.");
  return value;
};

export const parseWebhooksResult = (raw: unknown): WebhooksResult => {
  const value = localNodeSuccessResultSchema.parse(raw);
  if (value.method.startsWith("webhooks.")) return value as WebhooksResult;
  throw new TypeError("Expected a webhooks result.");
};
