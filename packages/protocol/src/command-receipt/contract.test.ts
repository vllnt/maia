import { describe, expect, it } from "vitest";

import {
  localNodeRequestPayloadSchema,
  receiptListParametersSchema,
} from "../local-node/index.js";

import {
  COMMAND_RECEIPT_SCHEMA_VERSION,
  commandReceiptSchema,
  DEFAULT_RECEIPT_LIST_PAGE_SIZE,
  MAX_RECEIPT_LIST_PAGE_SIZE,
  MAX_RECEIPT_LIST_RESULT_BYTES,
  receiptGetParametersSchema,
  receiptGetResultSchema,
  receiptListCursorSchema,
  receiptListItemSchema,
  receiptListResultSchema,
} from "./contract.js";

const recordedAt = "2026-08-15T12:00:00.000Z";

const receipt = {
  actorId: "actor_local_user",
  aggregateRevision: "1",
  commandId: "command_01",
  createdAt: recordedAt,
  eventCursor: "1",
  method: "run.inbox.ack",
  receiptId: "receipt_01",
  schemaVersion: COMMAND_RECEIPT_SCHEMA_VERSION,
  state: "succeeded",
  target: { id: "mailbox_01", type: "orchestration-mailbox" },
  updatedAt: recordedAt,
} as const;

const listItem = {
  commandId: "command_01",
  createdAt: recordedAt,
  method: "run.inbox.ack",
  receiptId: "receipt_01",
  state: "succeeded",
  target: { id: "mailbox_01", type: "orchestration-mailbox" },
} as const;

describe("command receipt get", () => {
  it("keeps the keyed get contract unchanged", () => {
    expect(commandReceiptSchema.parse(receipt)).toEqual(receipt);
    expect(
      receiptGetParametersSchema.parse({ commandId: "command_01" }),
    ).toEqual({ commandId: "command_01" });
    expect(
      receiptGetResultSchema.parse({
        method: "receipt.get",
        receipt,
        result: { method: "run.inbox.ack" },
      }),
    ).toMatchObject({ method: "receipt.get", receipt });
  });

  it("accepts the pruned-event marker and rejects any other value", () => {
    const base = { method: "receipt.get", receipt, result: {} };
    expect(
      receiptGetResultSchema.parse({ ...base, eventsPruned: true }),
    ).toMatchObject({ eventsPruned: true });
    expect(
      receiptGetResultSchema.safeParse({ ...base, eventsPruned: false })
        .success,
    ).toBe(false);
  });

  it("rejects excess get parameters", () => {
    expect(
      receiptGetParametersSchema.safeParse({
        commandId: "command_01",
        extra: true,
      }).success,
    ).toBe(false);
  });
});

describe("receipt list parameters", () => {
  it("accepts a bounded newest-first page and optional exact filters", () => {
    expect(receiptListParametersSchema.parse({ limit: 8 })).toEqual({
      limit: 8,
    });
    expect(
      receiptListParametersSchema.parse({
        actor: "actor_local_user",
        afterCursor: "cursor_01",
        limit: 1,
        method: "run.inbox.ack",
        since: recordedAt,
        until: recordedAt,
      }),
    ).toEqual({
      actor: "actor_local_user",
      afterCursor: "cursor_01",
      limit: 1,
      method: "run.inbox.ack",
      since: recordedAt,
      until: recordedAt,
    });
    expect(DEFAULT_RECEIPT_LIST_PAGE_SIZE).toBe(8);
    expect(MAX_RECEIPT_LIST_PAGE_SIZE).toBe(32);
    expect(MAX_RECEIPT_LIST_RESULT_BYTES).toBe(64 * 1024);
  });

  it("rejects page bounds outside 1..32", () => {
    expect(receiptListParametersSchema.safeParse({ limit: 0 }).success).toBe(
      false,
    );
    expect(receiptListParametersSchema.safeParse({ limit: 33 }).success).toBe(
      false,
    );
    expect(receiptListParametersSchema.safeParse({ limit: 8.5 }).success).toBe(
      false,
    );
  });

  it("fails closed on missing and unknown cursors", () => {
    expect(receiptListCursorSchema.safeParse("").success).toBe(false);
    expect(receiptListCursorSchema.safeParse("cursor 01").success).toBe(false);
    expect(
      receiptListParametersSchema.safeParse({
        afterCursor: "",
        limit: 8,
      }).success,
    ).toBe(false);
    expect(
      receiptListParametersSchema.safeParse({
        afterCursor: { eventCursor: "1" },
        limit: 8,
      }).success,
    ).toBe(false);
  });

  it("fails closed on unknown actor and method filters", () => {
    expect(
      receiptListParametersSchema.safeParse({
        actor: "*",
        limit: 8,
      }).success,
    ).toBe(false);
    expect(
      receiptListParametersSchema.safeParse({
        actor: "unknown actor",
        limit: 8,
      }).success,
    ).toBe(false);
    expect(
      receiptListParametersSchema.safeParse({
        limit: 8,
        method: "*",
      }).success,
    ).toBe(false);
    expect(
      receiptListParametersSchema.safeParse({
        limit: 8,
        method: "run.*",
      }).success,
    ).toBe(false);
    expect(
      receiptListParametersSchema.safeParse({
        limit: 8,
        method: "run.",
      }).success,
    ).toBe(false);
    expect(
      receiptListParametersSchema.safeParse({
        limit: 8,
        method: "run inbox ack",
      }).success,
    ).toBe(false);
    expect(
      receiptListParametersSchema.safeParse({
        limit: 8,
        method: "RUN.CREATE",
      }).success,
    ).toBe(false);
    expect(
      receiptListParametersSchema.safeParse({
        limit: 8,
        method: "foo.bar",
      }).success,
    ).toBe(false);
    expect(
      receiptListParametersSchema.safeParse({
        limit: 8,
        method: "not.a.method",
      }).success,
    ).toBe(false);
    expect(
      receiptListParametersSchema.safeParse({
        limit: 8,
        method: "node.status",
      }).success,
    ).toBe(false);
    expect(
      receiptListParametersSchema.safeParse({
        limit: 8,
        method: "receipt.list",
      }).success,
    ).toBe(false);
    expect(
      localNodeRequestPayloadSchema.safeParse({
        method: "receipt.list",
        parameters: { limit: 8, method: "foo.bar" },
      }).success,
    ).toBe(false);
    expect(
      localNodeRequestPayloadSchema.safeParse({
        method: "receipt.list",
        parameters: { limit: 8, method: "not.a.method" },
      }).success,
    ).toBe(false);
    expect(
      localNodeRequestPayloadSchema.safeParse({
        method: "receipt.list",
        parameters: { limit: 8, method: "node.status" },
      }).success,
    ).toBe(false);
  });

  it("fails closed on inverted since/until windows", () => {
    expect(
      receiptListParametersSchema.safeParse({
        limit: 8,
        since: "2026-08-15T13:00:00.000Z",
        until: "2026-08-15T12:00:00.000Z",
      }).success,
    ).toBe(false);
    expect(
      receiptListParametersSchema.safeParse({
        limit: 8,
        since: "2026-99-15T12:00:00.000Z",
        until: recordedAt,
      }).success,
    ).toBe(false);
  });

  it("rejects excess properties on the list request", () => {
    expect(
      receiptListParametersSchema.safeParse({
        includeResult: true,
        limit: 8,
      }).success,
    ).toBe(false);
    expect(
      localNodeRequestPayloadSchema.safeParse({
        method: "receipt.list",
        parameters: { extra: true, limit: 8 },
      }).success,
    ).toBe(false);
  });
});

describe("receipt list result", () => {
  it("accepts identity items and an optional opaque cursor", () => {
    expect(
      receiptListResultSchema.parse({
        items: [listItem],
        method: "receipt.list",
        nextCursor: "cursor_02",
      }),
    ).toEqual({
      items: [listItem],
      method: "receipt.list",
      nextCursor: "cursor_02",
    });
    expect(
      receiptListResultSchema.parse({
        items: [],
        method: "receipt.list",
      }),
    ).toEqual({
      items: [],
      method: "receipt.list",
    });
    expect(receiptListItemSchema.parse(listItem)).toEqual(listItem);
    expect(
      receiptListItemSchema.parse({
        ...listItem,
        method: "project.create",
      }),
    ).toEqual({
      ...listItem,
      method: "project.create",
    });
  });

  it("rejects result, requestDigest, and path payloads", () => {
    expect(
      receiptListItemSchema.safeParse({
        ...listItem,
        result: { method: "run.inbox.ack" },
      }).success,
    ).toBe(false);
    expect(
      receiptListItemSchema.safeParse({
        ...listItem,
        requestDigest: "digest_01",
      }).success,
    ).toBe(false);
    expect(
      receiptListItemSchema.safeParse({
        ...listItem,
        path: "/tmp/receipt.json",
      }).success,
    ).toBe(false);
    expect(
      receiptListResultSchema.safeParse({
        items: [listItem],
        method: "receipt.list",
        result: { method: "run.inbox.ack" },
      }).success,
    ).toBe(false);
  });

  it("rejects oversized pages and excess result properties", () => {
    expect(
      receiptListResultSchema.safeParse({
        items: Array.from({ length: 33 }, (_, index) => ({
          ...listItem,
          commandId: `command_${String(index + 1).padStart(2, "0")}`,
          receiptId: `receipt_${String(index + 1).padStart(2, "0")}`,
        })),
        method: "receipt.list",
      }).success,
    ).toBe(false);
    expect(
      receiptListResultSchema.safeParse({
        items: [listItem],
        method: "receipt.list",
        sender: { kind: "client" },
      }).success,
    ).toBe(false);
  });
});
