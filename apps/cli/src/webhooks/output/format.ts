import type {
  WebhookDelivery,
  WebhookRecord,
  WebhooksChangeConfirmResult,
  WebhooksChangePreviewResult,
  WebhooksDeliveriesResult,
  WebhooksListResult,
} from "@maiaos/sdk";

import {
  cell,
  formatRows,
  tab,
  withNextPage,
} from "../../command-line/emit/index.js";

export type WebhooksResult =
  | WebhooksChangeConfirmResult
  | WebhooksChangePreviewResult
  | WebhooksDeliveriesResult
  | WebhooksListResult;

/** JSON output is the lossless SDK result; text is one line per row. */
export type CliWebhooksResult = {
  readonly command: WebhooksResult["method"];
  readonly result: WebhooksResult;
};

/** The last delivery error stays beside the state, so a hook whose sends park shows why. */
const hookLine = (hook: WebhookRecord): string =>
  tab([
    hook.id,
    hook.state,
    hook.revision,
    cell(hook.spec.url),
    hook.spec.events.join(","),
    hook.lastErrorClass ?? "",
  ]);

const deliveryLine = (delivery: WebhookDelivery): string =>
  tab([
    delivery.id,
    delivery.webhookId,
    delivery.state,
    delivery.kind,
    `attempts=${String(delivery.attempts)}`,
    delivery.errorClass ?? "",
  ]);

/** The spec a change adds, or the one of the webhook it acts on. */
const specOf = ({ change, current }: WebhooksChangePreviewResult) =>
  change.kind === "add" ? change.spec : current?.spec;

const specLines = (spec: WebhookRecord["spec"]): string[] => [
  spec.allowPrivate
    ? "allowPrivate=true (sends may reach private and loopback addresses)"
    : "allowPrivate=false",
  `url=${cell(spec.url)}`,
  `events=${spec.events.join(",")}`,
  `filters=${spec.filters.map(({ key, value }) => `${key}=${cell(value)}`).join(",") || "none"}`,
  `secretEnv=${spec.secretEnv}`,
];

const targetLines = (result: WebhooksChangePreviewResult): string[] => {
  const { change, deletesDeliveries } = result;
  return [
    ...(change.kind === "add" ? [] : [`revision=${change.expectedRevision}`]),
    ...(change.kind === "redeliver" ? [`delivery=${change.deliveryId}`] : []),
    ...(deletesDeliveries === undefined
      ? []
      : [`deletes=${String(deletesDeliveries)} deliveries`]),
  ];
};

/** Everything a confirmation rests on; the secret's value never exists here, the variable name alone. */
const previewLines = (result: WebhooksChangePreviewResult): string => {
  const { change, commandId, expiresAt, webhookId } = result;
  const spec = specOf(result);
  const header = tab([
    change.kind,
    webhookId,
    `command=${commandId}`,
    `expires=${expiresAt}`,
  ]);
  return `${[header, ...(spec === undefined ? [] : specLines(spec)), ...targetLines(result)].join("\n")}\n`;
};

const confirmLine = ({
  delivery,
  receipt,
  webhook,
}: WebhooksChangeConfirmResult): string =>
  `${tab([webhook.id, webhook.state, webhook.revision, receipt.receiptId, delivery])}\n`;

const HOOK_HEADERS = [
  "WEBHOOK",
  "STATE",
  "REVISION",
  "URL",
  "EVENTS",
  "LAST ERROR",
];

const DELIVERY_HEADERS = [
  "DELIVERY",
  "WEBHOOK",
  "STATE",
  "KIND",
  "ATTEMPTS",
  "ERROR",
];

/** Human text never carries the preview proof; `--json` does, for confirmation. */
export const formatWebhooksResult = ({ result }: CliWebhooksResult): string => {
  switch (result.method) {
    case "webhooks.list":
      return withNextPage(
        formatRows(result.items, hookLine, {
          empty: "No webhooks.",
          headers: HOOK_HEADERS,
        }),
        result.nextCursor,
      );
    case "webhooks.deliveries":
      return withNextPage(
        formatRows(result.items, deliveryLine, {
          empty: "No deliveries.",
          headers: DELIVERY_HEADERS,
        }),
        result.nextCursor,
      );
    case "webhooks.change.preview":
      return previewLines(result);
    case "webhooks.change.confirm":
      return confirmLine(result);
  }
};
