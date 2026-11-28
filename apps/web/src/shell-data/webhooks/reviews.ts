import type {
  WebhooksChangeConfirmResult,
  WebhooksChangePreviewResult,
} from "@maiaos/sdk";

import type { Review } from "../../preview-shell/skills";

const CONFIRM_LAST = "Nothing changes until you confirm.";

const deliveriesOf = (count: number | undefined) =>
  count === undefined || count === 0
    ? ""
    : ` and deletes its ${String(count)} ${count === 1 ? "delivery" : "deliveries"}`;

/** What a person confirms for a webhook change, in the Node's preview's words. */
export const webhookReview = ({
  change,
  current,
  deletesDeliveries,
}: WebhooksChangePreviewResult): Review => {
  if (change.kind === "add")
    return {
      confirm: "Add webhook",
      description: `The Node posts ${change.spec.events.join(", ")} to ${change.spec.url}, signed with the secret in ${change.spec.secretEnv}. ${CONFIRM_LAST}`,
      title: `Add a webhook to ${change.spec.url}?`,
    };
  const url = current?.spec.url ?? "this address";
  return {
    confirm: "Remove webhook",
    description: `The Node stops posting to ${url}${deliveriesOf(deletesDeliveries)}. ${CONFIRM_LAST}`,
    title: `Remove the webhook to ${url}?`,
  };
};

/** The Node's receipt for a confirmed webhook change, in words. */
export const webhookReceipt = ({
  delivery,
  kind,
  receipt,
  webhook,
}: WebhooksChangeConfirmResult): string => {
  const done = kind === "add" ? "Webhook added" : "Webhook removed";
  return `${delivery === "duplicate" ? "Already done" : done} at revision ${webhook.revision}. Receipt ${receipt.receiptId}.`;
};
