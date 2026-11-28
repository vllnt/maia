const webhooks = () => import("../index.js");

/** Outbound webhooks that carry Node events, signed, to an HTTP address. */
export const WEBHOOKS_TREE = {
  groups: [["webhooks", "Signed outbound webhooks for Node events."]],
  leaves: [
    [
      "webhooks list [--limit <1..100>] [--after <cursor>]",
      1,
      "webhooks.list",
      "List webhooks.",
      { run: [webhooks, "runWebhooksList"] },
    ],
    [
      "webhooks deliveries [--webhook <webhook-id>] [--failed] [--limit <1..100>] [--after <cursor>]",
      1,
      "webhooks.deliveries",
      "List webhook deliveries; --failed lists parked and denied ones.",
      { run: [webhooks, "runWebhooksDeliveries"] },
    ],
    [
      "webhooks add (--url <http-url> --secret-env <MAIA_WEBHOOK_SECRET_NAME> --event <kind>... [--label <key=value>...] [--project <project-id>] [--node-id <node-id>] [--allow-private] [--command-id <id>] [--dry-run | --yes] | --confirm-stdin)",
      1,
      ["webhooks.change.preview", "webhooks.change.confirm"],
      "Add a webhook after a preview.",
      { kind: "two-phase", run: [webhooks, "runWebhooksAdd"] },
    ],
    [
      "webhooks test (<webhook-id> --expected-revision <revision> [--command-id <id>] [--dry-run | --yes] | --confirm-stdin)",
      1,
      ["webhooks.change.preview", "webhooks.change.confirm"],
      "Send a test event to a webhook after a preview.",
      { kind: "two-phase", run: [webhooks, "runWebhooksTest"] },
    ],
    [
      "webhooks remove (<webhook-id> --expected-revision <revision> [--command-id <id>] [--dry-run | --yes] | --confirm-stdin)",
      1,
      ["webhooks.change.preview", "webhooks.change.confirm"],
      "Remove a webhook and its deliveries after a preview.",
      { kind: "two-phase", run: [webhooks, "runWebhooksRemove"] },
    ],
    [
      "webhooks redeliver (<delivery-id> --expected-revision <revision> [--command-id <id>] [--dry-run | --yes] | --confirm-stdin)",
      1,
      ["webhooks.change.preview", "webhooks.change.confirm"],
      "Send a delivery again after a preview.",
      { kind: "two-phase", run: [webhooks, "runWebhooksRedeliver"] },
    ],
  ],
} as const;
