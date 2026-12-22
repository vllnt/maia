import {
  WEBHOOK_SECRET_ENV_PREFIX,
  type WebhookChange,
  type WebhooksChangeConfirmResult,
  type WebhooksChangePreviewResult,
} from "@maiaos/protocol";

import type { WebhooksStoreContext } from "../preview.js";
import type { WebhooksRequest } from "../request/index.js";
import { executeWebhooksStoreRequest } from "../store.js";

/** The connection the store takes, typed by the store's own context. */
type StoreDatabase = WebhooksStoreContext["database"];

export const actorId = "actor_local_user";
export const spec = {
  allowPrivate: false,
  events: ["session.idle", "node.started"],
  filters: [],
  secretEnv: `${WEBHOOK_SECRET_ENV_PREFIX}HOOK`,
  url: "https://receiver.example/hook",
} as const;
let clock = 0;
let commands = 0;
let entropy = 0;
export const tick = (): string =>
  new Date(
    Date.parse("2026-11-03T09:00:00.000Z") + ++clock * 1000,
  ).toISOString();
const nextCommand = (): string => `command_hook_${String(++commands)}`;
export const sequentialBytes = (size: number): Uint8Array => {
  const bytes = new Uint8Array(size);
  new DataView(bytes.buffer).setUint32(size - 4, ++entropy);
  return bytes;
};
export const proofKey = new Uint8Array(32).fill(7);

export const run = (
  database: StoreDatabase,
  request: WebhooksRequest,
  now = tick(),
) =>
  executeWebhooksStoreRequest(
    {
      actorId,
      database,
      proofKey,
      randomBytes: sequentialBytes,
      sampleNow: () => now,
    },
    request,
  );

export const preview = (
  database: StoreDatabase,
  change: WebhookChange,
  commandId = nextCommand(),
): WebhooksChangePreviewResult => {
  const result = run(database, {
    method: "webhooks.change.preview",
    parameters: { change, commandId },
  });
  if (result.method !== "webhooks.change.preview") throw new Error("preview");
  return result;
};

export const confirmOf = (
  database: StoreDatabase,
  shown: WebhooksChangePreviewResult,
  now?: string,
): WebhooksChangeConfirmResult => {
  const result = run(
    database,
    {
      method: "webhooks.change.confirm",
      parameters: {
        change: shown.change,
        commandId: shown.commandId,
        inputDigest: shown.inputDigest,
        proof: shown.proof,
      },
    },
    now,
  );
  if (result.method !== "webhooks.change.confirm") throw new Error("confirm");
  return result;
};

export const change = (database: StoreDatabase, input: WebhookChange) =>
  confirmOf(database, preview(database, input));

export const count = (database: StoreDatabase, table: string): number =>
  Number(database.prepare(`SELECT count(*) AS n FROM ${table}`).get()?.n ?? -1);
