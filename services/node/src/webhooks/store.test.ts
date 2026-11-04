import type { DatabaseSync } from "node:sqlite";

import type {
  WebhookChange,
  WebhooksChangeConfirmResult,
  WebhooksChangePreviewResult,
} from "@maiaos/protocol";
import { beforeEach, describe, expect, it } from "vitest";

import { listAggregateEvents } from "../events/index.js";
import { NodeRuntimeError } from "../runtime/errors/index.js";
import { makeSessionTestDatabase } from "../testing/database.js";

import type { WebhooksRequest } from "./contract.js";
import { executeWebhooksStoreRequest } from "./store.js";

const actorId = "actor_local_user";
const spec = {
  allowPrivate: false,
  events: ["session.idle", "node.started"],
  filters: [],
  secretEnv: "MAIA_HOOK_SECRET",
  url: "https://receiver.example/hook",
} as const;
let clock = 0;
let commands = 0;
let entropy = 0;
const tick = (): string =>
  new Date(
    Date.parse("2026-11-03T09:00:00.000Z") + ++clock * 1000,
  ).toISOString();
const nextCommand = (): string => `command_hook_${String(++commands)}`;
const sequentialBytes = (size: number): Uint8Array => {
  const bytes = new Uint8Array(size);
  new DataView(bytes.buffer).setUint32(size - 4, ++entropy);
  return bytes;
};
const proofKey = new Uint8Array(32).fill(7);

const run = (database: DatabaseSync, request: WebhooksRequest, now = tick()) =>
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

const preview = (
  database: DatabaseSync,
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

const confirmOf = (
  database: DatabaseSync,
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

const change = (database: DatabaseSync, input: WebhookChange) =>
  confirmOf(database, preview(database, input));

const refused = (action: () => unknown): string => {
  try {
    action();
  } catch (error) {
    if (error instanceof NodeRuntimeError) return error.message;
    throw error;
  }
  return "";
};

let database: DatabaseSync;
beforeEach(() => {
  database = makeSessionTestDatabase();
});

describe("webhooks store", () => {
  it("adds a webhook through preview, confirm and a receipt that names the hook", () => {
    const shown = preview(database, { kind: "add", spec });
    expect(shown.current).toBeUndefined();
    const added = confirmOf(database, shown);
    expect(added.delivery).toBe("new");
    expect(added.kind).toBe("add");
    expect(added.webhook).toMatchObject({
      droppedParked: 0,
      gapResets: 0,
      id: shown.webhookId,
      revision: "1",
      state: "active",
    });
    expect(added.receipt).toMatchObject({
      method: "webhooks.change.confirm",
      target: { id: shown.webhookId, type: "webhook" },
    });
    expect(JSON.stringify(added)).not.toContain("secret-value");
  });

  it("replays an exact retry as the same receipt", () => {
    const shown = preview(database, { kind: "add", spec });
    const first = confirmOf(database, shown);
    const again = confirmOf(database, shown);
    expect(again.delivery).toBe("duplicate");
    expect(again.receipt.receiptId).toBe(first.receipt.receiptId);
  });

  it("refuses a wrong digest, a reused proof and an expired preview", () => {
    const shown = preview(database, { kind: "add", spec });
    expect(
      refused(() =>
        run(database, {
          method: "webhooks.change.confirm",
          parameters: {
            change: shown.change,
            commandId: shown.commandId,
            inputDigest: `sha256:${"0".repeat(64)}`,
            proof: shown.proof,
          },
        }),
      ),
    ).toContain("no longer matches");
    const late = new Date(Date.parse(shown.expiresAt) + 1000).toISOString();
    expect(refused(() => confirmOf(database, shown, late))).toContain(
      "no longer matches",
    );
    confirmOf(
      database,
      shown,
      new Date(Date.parse(shown.issuedAt) + 1000).toISOString(),
    );
  });

  it("refuses a different change under a used command ID", () => {
    const shown = preview(database, { kind: "add", spec });
    expect(
      refused(() =>
        preview(
          database,
          { kind: "add", spec: { ...spec, url: "https://other.example/hook" } },
          shown.commandId,
        ),
      ),
    ).toContain("different webhook change");
  });

  it("queues a test delivery and bumps the revision", () => {
    const added = change(database, { kind: "add", spec });
    const tested = change(database, {
      expectedRevision: added.webhook.revision,
      kind: "test",
      webhookId: added.webhook.id,
    });
    expect(tested.webhook.revision).toBe("2");
    expect(tested.deliveryId).toBeDefined();
    const listed = run(database, {
      method: "webhooks.deliveries",
      parameters: { limit: 10, webhookId: added.webhook.id },
    });
    if (listed.method !== "webhooks.deliveries") throw new Error("list");
    expect(listed.items).toMatchObject([
      { id: tested.deliveryId, kind: "webhook.test", state: "pending" },
    ]);
  });

  it("refuses a stale revision", () => {
    const added = change(database, { kind: "add", spec });
    change(database, {
      expectedRevision: "1",
      kind: "test",
      webhookId: added.webhook.id,
    });
    expect(
      refused(() =>
        preview(database, {
          expectedRevision: "1",
          kind: "remove",
          webhookId: added.webhook.id,
        }),
      ),
    ).toContain("not active at that revision");
  });

  it("sends a parked delivery again and refuses one still in progress", () => {
    const added = change(database, { kind: "add", spec });
    const tested = change(database, {
      expectedRevision: "1",
      kind: "test",
      webhookId: added.webhook.id,
    });
    const redeliver = (revision: string) => ({
      deliveryId: tested.deliveryId ?? "",
      expectedRevision: revision,
      kind: "redeliver" as const,
    });
    expect(refused(() => preview(database, redeliver("2")))).toContain(
      "cannot be sent again",
    );
    expect(
      refused(() =>
        preview(database, {
          ...redeliver("2"),
          deliveryId: `delivery_${"0".repeat(32)}`,
        }),
      ),
    ).toContain("cannot be sent again");
    database
      .prepare("UPDATE webhook_deliveries SET state = 'dead', attempts = 10")
      .run();
    const again = change(database, redeliver("2"));
    expect(again.webhook.revision).toBe("3");
    expect(
      database.prepare("SELECT state, attempts FROM webhook_deliveries").get(),
    ).toMatchObject({ attempts: 0, state: "pending" });
  });

  it("refuses a test and a redelivery while the webhook holds 1,000 waiting sends", () => {
    const added = change(database, { kind: "add", spec });
    database
      .prepare(
        `WITH RECURSIVE n(value) AS (SELECT 1 UNION ALL SELECT value + 1 FROM n WHERE value < 1001)
         INSERT INTO webhook_deliveries(delivery_id, webhook_id, event_id, kind, state, attempts, body_json, created_at, updated_at)
         SELECT 'delivery_' || printf('%032d', value), ?, 'evt_' || printf('%032d', value), 'session.idle',
                CASE WHEN value = 1001 THEN 'dead' ELSE 'pending' END, 0, '{}', '2026-11-03T09:00:00.000Z', '2026-11-03T09:00:00.000Z' FROM n`,
      )
      .run(added.webhook.id);
    const test = preview(database, {
      expectedRevision: "1",
      kind: "test",
      webhookId: added.webhook.id,
    });
    expect(refused(() => confirmOf(database, test))).toContain(
      "most waiting sends",
    );
    const again = preview(database, {
      deliveryId: `delivery_${"0".repeat(28)}1001`,
      expectedRevision: "1",
      kind: "redeliver",
    });
    expect(refused(() => confirmOf(database, again))).toContain(
      "most waiting sends",
    );
  });

  it("removes a webhook, deletes its deliveries and says so in the preview", () => {
    const added = change(database, { kind: "add", spec });
    change(database, {
      expectedRevision: "1",
      kind: "test",
      webhookId: added.webhook.id,
    });
    const shown = preview(database, {
      expectedRevision: "2",
      kind: "remove",
      webhookId: added.webhook.id,
    });
    expect(shown.deletesDeliveries).toBe(1);
    const removed = confirmOf(database, shown);
    expect(removed.webhook.state).toBe("removed");
    expect(
      database.prepare("SELECT 1 FROM webhook_deliveries").get(),
    ).toBeUndefined();
    expect(
      refused(() =>
        preview(database, {
          expectedRevision: "3",
          kind: "remove",
          webhookId: added.webhook.id,
        }),
      ),
    ).toContain("not active");
  });

  it("holds at most 32 active webhooks", () => {
    Array.from({ length: 32 }).forEach(() => {
      change(database, { kind: "add", spec });
    });
    expect(refused(() => preview(database, { kind: "add", spec }))).toContain(
      "most webhooks",
    );
  });

  it("rechecks the cap when two open previews both confirm", () => {
    Array.from({ length: 31 }).forEach(() => {
      change(database, { kind: "add", spec });
    });
    const first = preview(database, { kind: "add", spec });
    const second = preview(database, { kind: "add", spec });
    confirmOf(database, first);
    expect(refused(() => confirmOf(database, second))).toContain(
      "most webhooks",
    );
  });

  it("pages the list and the deliveries", () => {
    Array.from({ length: 3 }).forEach(() => {
      change(database, { kind: "add", spec });
    });
    const first = run(database, {
      method: "webhooks.list",
      parameters: { limit: 2 },
    });
    if (first.method !== "webhooks.list") throw new Error("list");
    expect(first.items).toHaveLength(2);
    const second = run(database, {
      method: "webhooks.list",
      parameters: { afterCursor: first.nextCursor ?? "", limit: 2 },
    });
    if (second.method !== "webhooks.list") throw new Error("list");
    expect(second.items).toHaveLength(1);
    expect(second.nextCursor).toBeUndefined();
  });

  it("records one webhook journal event per action", () => {
    const added = change(database, { kind: "add", spec });
    change(database, {
      expectedRevision: "1",
      kind: "test",
      webhookId: added.webhook.id,
    });
    expect(
      listAggregateEvents(database, {
        afterAggregateSequence: "0",
        aggregateId: added.webhook.id,
        aggregateType: "webhook",
        limit: 10,
      }).map((event) => event.eventType),
    ).toEqual(["webhook.added", "webhook.tested"]);
  });
});
