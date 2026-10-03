import assert from "node:assert/strict";
import test from "node:test";

import type { ReceiptListResult } from "@maiaos/sdk";
import { receiptListResultSchema } from "@maiaos/sdk";

import {
  formatReceiptList,
  projectReceiptListItem,
  projectReceiptListResult,
} from "./compact-list.js";

const recordedAt = "2026-08-15T12:00:00.000Z";
const HARD_LIST_BYTES = 64 * 1024;
const EMPTY_PAGE_BYTES = 128;
const DEFAULT_PAGE_BYTES = 2048;
const SINGLE_ITEM_BYTES = 256;

const listedReceipt = {
  commandId: "command_01",
  createdAt: recordedAt,
  method: "run.inbox.ack",
  receiptId: "receipt_01",
  state: "succeeded" as const,
  target: { id: "mailbox_01", type: "orchestration-mailbox" },
} as const satisfies ReceiptListResult["items"][number];

const protocolPage = (
  items: ReceiptListResult["items"],
  nextCursor?: string,
): ReceiptListResult => ({
  items,
  method: "receipt.list",
  ...(nextCursor === undefined ? {} : { nextCursor }),
});

const typicalReceipts = (count: number): ReceiptListResult["items"] =>
  Array.from({ length: count }, (_, index) => ({
    ...listedReceipt,
    commandId: `command_${String(index + 1).padStart(2, "0")}`,
    receiptId: `receipt_${String(index + 1).padStart(2, "0")}`,
  }));

const wrapCompact = (value: unknown): string =>
  `${JSON.stringify({ ok: true, result: value })}\n`;

const utf8Bytes = (value: string): number => Buffer.byteLength(value, "utf8");

const assertAlphabetical = (value: unknown): void => {
  if (Array.isArray(value)) {
    value.forEach((item) => {
      assertAlphabetical(item);
    });
    return;
  }
  if (value === null || typeof value !== "object") return;
  const keys = Object.keys(value);
  assert.deepEqual(keys, [...keys].sort());
  keys.forEach((key) => {
    assertAlphabetical((value as Record<string, unknown>)[key]);
  });
};

void test("projects alphabetical compact keys and omits payload fields", () => {
  const withCursor = projectReceiptListResult(
    protocolPage([listedReceipt], "cursor_02"),
  );
  const withoutCursor = projectReceiptListResult(protocolPage([listedReceipt]));
  assert.deepEqual(Object.keys(withCursor), [
    "command",
    "count",
    "items",
    "nextCursor",
  ]);
  assert.deepEqual(Object.keys(withoutCursor), ["command", "count", "items"]);
  assert.deepEqual(Object.keys(withCursor.items[0] ?? {}), [
    "commandId",
    "createdAt",
    "method",
    "receiptId",
    "state",
    "target",
  ]);
  assertAlphabetical(withCursor);
  assertAlphabetical(withoutCursor);
  assert.doesNotMatch(
    JSON.stringify(withCursor),
    /"result"|requestDigest|rootPath|path"|"actorId"|aggregateRevision|eventCursor|schemaVersion|updatedAt/u,
  );
  assert.equal(withCursor.nextCursor, "cursor_02");
  assert.equal("nextCursor" in withoutCursor, false);
});

void test("keeps recovery identities needed to compose receipt show", () => {
  const compact = projectReceiptListResult(
    protocolPage([listedReceipt], "cursor_02"),
  );
  assert.equal(compact.command, "receipt.list");
  assert.equal(compact.count, 1);
  assert.equal(compact.nextCursor, "cursor_02");
  assert.deepEqual(compact.items[0], {
    commandId: "command_01",
    createdAt: recordedAt,
    method: "run.inbox.ack",
    receiptId: "receipt_01",
    state: "succeeded",
    target: { id: "mailbox_01", type: "orchestration-mailbox" },
  });
});

void test("meets empty, single-item, default, and hard page-byte budgets", () => {
  const empty = projectReceiptListResult(protocolPage([]));
  const emptyBytes = utf8Bytes(wrapCompact(empty));
  assert.equal(emptyBytes <= EMPTY_PAGE_BYTES, true);
  assert.equal(emptyBytes, 69);

  const one = projectReceiptListResult(
    protocolPage([listedReceipt], "cursor_02"),
  );
  const oneItemBytes = utf8Bytes(JSON.stringify(one.items[0]));
  assert.equal(oneItemBytes <= SINGLE_ITEM_BYTES, true);
  assert.equal(oneItemBytes, 195);

  const defaultPage = projectReceiptListResult(
    protocolPage(typicalReceipts(8), "command_08"),
  );
  const defaultBytes = utf8Bytes(wrapCompact(defaultPage));
  assert.equal(defaultBytes <= DEFAULT_PAGE_BYTES, true);
  assert.equal(defaultBytes, 1662);

  const maxPage = projectReceiptListResult(protocolPage(typicalReceipts(32)));
  const maxBytes = utf8Bytes(wrapCompact(maxPage));
  assert.equal(maxBytes <= HARD_LIST_BYTES, true);
  assert.equal(maxBytes, 6341);
});

void test("prints human TSV without JSON, result, digest, or paths", () => {
  const empty = formatReceiptList(projectReceiptListResult(protocolPage([])));
  assert.equal(empty, "No receipts.\n");
  const one = formatReceiptList(
    projectReceiptListResult(protocolPage([listedReceipt], "cursor_02")),
  );
  assert.equal(
    one,
    [
      "COMMAND     METHOD         STATE      TARGET                 TARGET ID",
      "command_01  run.inbox.ack  succeeded  orchestration-mailbox  mailbox_01",
      "next: --after cursor_02",
      "",
    ].join("\n"),
  );
  assert.doesNotMatch(
    one,
    /\{|result|requestDigest|rootPath|createdAt|schemaVersion/u,
  );
});

void test("is a CLI-only projector and leaves the protocol list schema lossless", () => {
  const protocol = protocolPage([listedReceipt], "cursor_02");
  assert.equal(receiptListResultSchema.safeParse(protocol).success, true);
  const compact = projectReceiptListResult(protocol);
  assert.equal(receiptListResultSchema.safeParse(compact).success, false);
  assert.deepEqual(projectReceiptListItem(listedReceipt), compact.items[0]);
  assert.equal("method" in compact, false);
  assert.equal("result" in compact, false);
});
