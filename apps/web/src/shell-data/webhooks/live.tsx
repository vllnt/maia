"use client";

import { useRef } from "react";

import { Effect } from "effect";

import { type Fault, FAULT_MESSAGES } from "../../connection";
import {
  HostProvider,
  type LiveSource,
  useFlow,
  useLiveSource,
} from "../../host";
import type { ChangeFlow } from "../../preview-shell/node-flow";
import type { WebhookEntry } from "../../preview-shell/settings";
import {
  type WebhookAsk,
  type WebhookRow,
  type WebhooksRead,
  WebhooksSection,
} from "../../preview-shell/webhooks";

import {
  confirmWebhookChange,
  previewWebhookChange,
  readWebhookRows,
} from "./commands";
import { webhookReceipt, webhookReview } from "./reviews";

const SOURCE: LiveSource<readonly WebhookRow[], Fault> = {
  every: "15 seconds",
  onDefect: "offline",
  read: readWebhookRows,
};

/**
 * One webhook change through the Node: the preview, the person's
 * confirmation, then the receipt; `onDone` reads the list again, and an
 * add clears its form.
 */
const useWebhookChange = (refresh: () => void): ChangeFlow<WebhookAsk> => {
  const request = useRef<undefined | WebhookAsk>(undefined);
  const flow = useFlow({
    confirm: confirmWebhookChange,
    onDone: () => {
      const asked = request.current;
      if (asked?.kind === "add") asked.onDone?.();
      refresh();
    },
    preview: () =>
      request.current === undefined
        ? Effect.fail({ text: "Nothing to change yet." })
        : previewWebhookChange(request.current),
    receipt: webhookReceipt,
    review: webhookReview,
  });
  return {
    ...flow,
    ask: (next) => {
      request.current = next;
      flow.onAsk();
    },
  };
};

const Webhooks = () => {
  const { refresh, state } = useLiveSource(SOURCE);
  const change = useWebhookChange(refresh);
  const read: WebhooksRead =
    state.status === "ready"
      ? { rows: state.value, status: "ready" }
      : state.status === "failed"
        ? { status: "failed", text: FAULT_MESSAGES[state.fault] }
        : { status: "loading" };
  return <WebhooksSection change={change} read={read} />;
};

/**
 * Settings › Webhooks over the page's connection: Settings renders it
 * outside the frame's own provider, so it mounts the page's connection
 * itself, and until the page connects it lists what the settings read gave.
 */
export const WebhooksLive = ({
  webhooks,
}: {
  readonly webhooks: readonly WebhookEntry[];
}) => (
  <HostProvider
    fallback={<WebhooksSection read={{ rows: webhooks, status: "ready" }} />}
  >
    <Webhooks />
  </HostProvider>
);
