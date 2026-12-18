import assert from "node:assert/strict";
import test from "node:test";

import type { WebhookRecord } from "@maiaos/sdk";

import { formatWebhooksResult } from "./format.js";

const at = "2026-11-03T12:00:00.000Z";
const record = {
  actorId: "actor_local_user",
  createdAt: at,
  droppedParked: 0,
  gapResets: 0,
  id: "hook_1",
  revision: "1",
  schemaVersion: "maia.webhook/v1",
  spec: {
    allowPrivate: false,
    events: ["session.ended"],
    filters: [],
    secretEnv: "HOOK_SECRET",
    url: "https://hooks.example.com/maia",
  },
  state: "active",
  updatedAt: at,
} as const;

void test("a list prints a header and one line per webhook, the secret name never", () => {
  const text = formatWebhooksResult({
    command: "webhooks.list",
    result: { items: [record], method: "webhooks.list" },
  });
  assert.match(text, /^WEBHOOK +STATE +REVISION +URL +EVENTS +LAST ERROR\n/u);
  assert.match(text, /hook_1 +active +1 +https:\/\/hooks.example.com\/maia/u);
  assert.equal(text.includes("HOOK_SECRET"), false);
});

void test("a list shows each webhook's last delivery error beside its state, and an empty cell for a healthy one", () => {
  const parked = {
    ...record,
    id: "hook_2",
    lastErrorClass: "address_refused",
  } as const;
  const result = {
    items: [parked, record],
    method: "webhooks.list",
  } as const;
  const text = formatWebhooksResult({ command: "webhooks.list", result });
  const [header = "", refused = "", healthy = ""] = text.split("\n");
  assert.match(header, /^WEBHOOK +STATE +REVISION +URL +EVENTS +LAST ERROR$/u);
  assert.match(
    refused,
    /^hook_2 +active +1 +https:\/\/hooks.example.com\/maia +session.ended +address_refused$/u,
  );
  assert.match(
    healthy,
    /^hook_1 +active +1 +https:\/\/hooks.example.com\/maia +session.ended *$/u,
  );
});

void test("an empty page says so", () => {
  assert.equal(
    formatWebhooksResult({
      command: "webhooks.deliveries",
      result: { items: [], method: "webhooks.deliveries" },
    }),
    "No deliveries.\n",
  );
});

type PreviewResult = Extract<
  Parameters<typeof formatWebhooksResult>[0]["result"],
  { readonly method: "webhooks.change.preview" }
>;

const previewOf = (
  change: PreviewResult["change"],
  spec: WebhookRecord["spec"] = record.spec,
) =>
  formatWebhooksResult({
    command: "webhooks.change.preview",
    result: {
      actorId: "actor_local_user",
      change,
      commandId: "command_hook",
      current: { ...record, spec },
      expiresAt: at,
      inputDigest: `sha256:${"a".repeat(64)}`,
      issuedAt: at,
      method: "webhooks.change.preview",
      proof: "proof",
      webhookId: "hook_1",
    },
  });

void test("a preview shows what the confirmation rests on and never a secret value", () => {
  const spec = {
    ...record.spec,
    allowPrivate: true,
    events: ["session.ended", "session.idle"] as const,
    filters: [{ key: "label.team", value: "core" }] as const,
  };
  const text = previewOf({ kind: "add", spec }, spec);
  assert.match(text, /allowPrivate=true \(sends may reach private/u);
  assert.match(text, /events=session.ended,session.idle/u);
  assert.match(text, /filters=label.team=core/u);
  assert.match(text, /secretEnv=HOOK_SECRET/u);
});

void test("a removal names the revision and a redelivery names its delivery", () => {
  const removal = previewOf({
    expectedRevision: "4",
    kind: "remove",
    webhookId: "hook_1",
  });
  assert.match(removal, /allowPrivate=false/u);
  assert.match(removal, /revision=4/u);
  const redelivery = previewOf({
    deliveryId: "delivery_9",
    expectedRevision: "4",
    kind: "redeliver",
  });
  assert.match(redelivery, /revision=4\ndelivery=delivery_9/u);
});
