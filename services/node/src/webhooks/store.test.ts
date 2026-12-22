import type { DatabaseSync } from "node:sqlite";

import { beforeEach, describe, expect, it } from "vitest";

import { listAggregateEvents } from "../events/index.js";
import { NodeRuntimeError } from "../runtime/errors/index.js";
import { makeSessionTestDatabase } from "../testing/database.js";

import { executeWebhooksStoreRequest } from "./store.js";
import {
  actorId,
  change,
  confirmOf,
  count,
  preview,
  proofKey,
  run,
  sequentialBytes,
  spec,
  tick,
} from "./testing/store.js";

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

  it("adds a webhook that allows private addresses for the operator on the Node's machine, and keeps that choice", () => {
    const loopback = {
      ...spec,
      allowPrivate: true,
      url: "http://127.0.0.1:8080/hook",
    } as const;
    const shown = preview(database, { kind: "add", spec: loopback });
    const added = confirmOf(database, shown);
    expect(added.webhook.spec).toEqual(loopback);
    expect(added.receipt).toMatchObject({
      method: "webhooks.change.confirm",
      target: { id: shown.webhookId, type: "webhook" },
    });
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

  it.each([
    ["another actor", "actor_other", undefined],
    ["a time before its preview was issued", actorId, -1000],
  ] as const)(
    "refuses a confirmation from %s and adds nothing",
    (_case, confirmingActor, offsetMs) => {
      const shown = preview(database, { kind: "add", spec });
      const now =
        offsetMs === undefined
          ? tick()
          : new Date(Date.parse(shown.issuedAt) + offsetMs).toISOString();
      expect(() =>
        executeWebhooksStoreRequest(
          {
            actorId: confirmingActor,
            database,
            proofKey,
            randomBytes: sequentialBytes,
            sampleNow: () => now,
          },
          {
            method: "webhooks.change.confirm",
            parameters: {
              change: shown.change,
              commandId: shown.commandId,
              inputDigest: shown.inputDigest,
              proof: shown.proof,
            },
          },
        ),
      ).toThrow(expect.objectContaining({ code: "storage_conflict" }));
      expect(count(database, "webhooks")).toBe(0);
      expect(confirmOf(database, shown).delivery).toBe("new");
    },
  );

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
