import {
  webhookChangeSchema,
  type WebhooksChangeConfirmParameters,
  type WebhooksChangeConfirmResult,
  webhooksChangeConfirmResultSchema,
  type WebhooksChangePreviewParameters,
  type WebhooksChangePreviewResult,
  webhooksChangePreviewResultSchema,
  webhooksDeliveriesResultSchema,
  type WebhooksListParameters,
  webhooksListResultSchema,
} from "@maiaos/protocol";

import {
  type EffectClient,
  type LocalNodeEffectRequester,
  verifiedMutation,
} from "../request/effect.js";
import { MaiaClientError } from "../request/index.js";

import type { WebhooksClient } from "./webhooks.js";

const requireMatch = (matches: boolean): void => {
  if (!matches)
    throw new MaiaClientError(
      "invalid_response",
      "The webhook response did not match the request.",
    );
};

/** Equal values with any key order, so a trimmed echo still matches. */
const canonical = (value: unknown): string =>
  JSON.stringify(value, (_key, nested: unknown) =>
    typeof nested !== "object" || nested === null || Array.isArray(nested)
      ? nested
      : Object.fromEntries(
          Object.entries(nested).toSorted(([left], [right]) =>
            left.localeCompare(right),
          ),
        ),
  );

const parsePreview = (
  value: unknown,
  input: WebhooksChangePreviewParameters,
): WebhooksChangePreviewResult => {
  const result = webhooksChangePreviewResultSchema.parse(value);
  requireMatch(
    result.commandId === input.commandId &&
      canonical(result.change) ===
        canonical(webhookChangeSchema.parse(input.change)),
  );
  return result;
};

/** Compares two values by content, whatever the key order. */
const sameCanonical = (left: unknown, right: unknown): boolean =>
  canonical(left) === canonical(right);

const parseConfirm = (
  value: unknown,
  input: WebhooksChangeConfirmParameters,
): WebhooksChangeConfirmResult => {
  const result = webhooksChangeConfirmResultSchema.parse(value);
  const change = webhookChangeSchema.parse(input.change);
  requireMatch(
    result.commandId === input.commandId &&
      result.inputDigest === input.inputDigest &&
      result.kind === change.kind &&
      (change.kind === "add"
        ? result.webhook.revision === "1" &&
          result.webhook.state === "active" &&
          sameCanonical(result.webhook.spec, change.spec)
        : (change.kind === "redeliver" ||
            result.webhook.id === change.webhookId) &&
          BigInt(result.webhook.revision) ===
            BigInt(change.expectedRevision) + 1n),
  );
  return result;
};

const withinPage = <TResult extends { readonly items: readonly unknown[] }>(
  result: TResult,
  input: WebhooksListParameters,
): TResult => {
  requireMatch(result.items.length <= input.limit);
  return result;
};

const makeReadOperations = <TError>(
  request: LocalNodeEffectRequester<TError>,
): Pick<
  EffectClient<WebhooksClient, MaiaClientError | TError>,
  "listWebhookDeliveries" | "listWebhooks"
> => ({
  listWebhookDeliveries: (parameters, options) =>
    request(
      { method: "webhooks.deliveries", parameters },
      {
        parse: (value) =>
          withinPage(webhooksDeliveriesResultSchema.parse(value), parameters),
      },
      options,
    ),
  listWebhooks: (parameters, options) =>
    request(
      { method: "webhooks.list", parameters },
      {
        parse: (value) =>
          withinPage(webhooksListResultSchema.parse(value), parameters),
      },
      options,
    ),
});

/** Outbound webhooks; a confirm with an unknown outcome reports `outcome_unknown`. */
export const makeWebhooksOperations = <TError>(
  request: LocalNodeEffectRequester<TError>,
): EffectClient<WebhooksClient, MaiaClientError | TError> => ({
  ...makeReadOperations(request),
  confirmWebhookChange: (parameters, options) =>
    verifiedMutation(
      request(
        { method: "webhooks.change.confirm", parameters },
        { parse: (value) => parseConfirm(value, parameters) },
        options,
      ),
      options,
    ),
  previewWebhookChange: (parameters, options) =>
    request(
      { method: "webhooks.change.preview", parameters },
      { parse: (value) => parsePreview(value, parameters) },
      options,
    ),
});
