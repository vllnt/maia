import type {
  WebhookChange,
  WebhooksChangeConfirmResult,
  WebhooksChangePreviewResult,
} from "@maiaos/sdk";
import { Effect } from "effect";

import {
  type Connection,
  readNode,
  type WriteFailure,
  writeNode,
} from "../../connection";
import type { WebhookAsk, WebhookRow } from "../../preview-shell/webhooks";

/** The first page Settings › Webhooks reads, as the settings read asks for it. */
const PAGE_SIZE = 100;

/**
 * The webhooks that still post (`webhooks.list`), each with the revision a
 * removal names; a removed one leaves the list.
 */
export const readWebhookRows = readNode((client, options) =>
  client.listWebhooks({ limit: PAGE_SIZE }, options),
).pipe(
  Effect.map(({ items }): readonly WebhookRow[] =>
    items
      .filter(({ state }) => state === "active")
      .map(({ id, lastErrorClass, revision, spec }) => ({
        events: spec.events,
        id,
        ...(lastErrorClass === undefined ? {} : { lastErrorClass }),
        revision,
        url: spec.url,
      })),
  ),
);

const changeOf = (ask: WebhookAsk): WebhookChange =>
  ask.kind === "add"
    ? {
        kind: "add",
        spec: {
          allowPrivate: ask.draft.allowPrivate,
          events: ask.draft.events,
          filters: [],
          secretEnv: ask.draft.secretEnv,
          url: ask.draft.url,
        },
      }
    : {
        expectedRevision: ask.revision,
        kind: "remove",
        webhookId: ask.webhookId,
      };

/** Asks the Node what the change would do (`webhooks.change.preview`); nothing changes yet. */
export const previewWebhookChange = (
  ask: WebhookAsk,
): Effect.Effect<WebhooksChangePreviewResult, WriteFailure, Connection> =>
  writeNode<WebhooksChangePreviewResult>((client, { commandId, options }) =>
    client.previewWebhookChange({ change: changeOf(ask), commandId }, options),
  );

/**
 * Confirms the previewed change (`webhooks.change.confirm`) under the
 * preview's command ID and proof, so a retry gets the same receipt.
 */
export const confirmWebhookChange = ({
  change,
  commandId,
  inputDigest,
  proof,
}: WebhooksChangePreviewResult): Effect.Effect<
  WebhooksChangeConfirmResult,
  WriteFailure,
  Connection
> =>
  writeNode<WebhooksChangeConfirmResult>(
    (client, { options }) =>
      client.confirmWebhookChange(
        { change, commandId, inputDigest, proof },
        options,
      ),
    commandId,
  );
