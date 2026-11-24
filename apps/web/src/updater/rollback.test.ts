import { describe, expect, it } from "vitest";

import type { RollbackPreview, RollbackReceipt } from "./commands";
import {
  isBusy,
  nextRollback,
  NO_ROLLBACK,
  type RollbackEvent,
  type RollbackFlow,
} from "./rollback";

const PREVIEW: RollbackPreview = {
  commandId: "command_one",
  from: "0.4.0",
  inputDigest: "a".repeat(64),
  method: "node.update.rollback.preview",
  node: "here",
  proof: "p".repeat(43),
  revision: "2",
  validUntil: "2026-11-24T15:10:00.000Z",
};

const RECEIPT: RollbackReceipt = {
  from: "0.4.0",
  method: "node.update.rollback.confirm",
  node: "here",
  receiptId: "receipt_one",
  replayed: false,
  revision: "3",
};

const REVIEW: RollbackFlow = { preview: PREVIEW, step: "review" };
const CONFIRMING: RollbackFlow = { preview: PREVIEW, step: "confirming" };
const REQUESTED: RollbackFlow = { receipt: RECEIPT, step: "requested" };
const FAILED: RollbackFlow = { step: "failed", text: "The Node said no." };
const PREVIEWING: RollbackFlow = { step: "previewing" };

const run = (events: readonly RollbackEvent[]) =>
  events.reduce(nextRollback, NO_ROLLBACK);

describe("the steps of a rollback", () => {
  it("goes from a press to a preview, a confirmation and a receipt", () => {
    expect(run([{ type: "asked" }])).toStrictEqual(PREVIEWING);
    expect(
      run([{ type: "asked" }, { preview: PREVIEW, type: "previewed" }]),
    ).toStrictEqual(REVIEW);
    expect(
      run([
        { type: "asked" },
        { preview: PREVIEW, type: "previewed" },
        { type: "confirmed" },
      ]),
    ).toStrictEqual(CONFIRMING);
    expect(
      run([
        { type: "asked" },
        { preview: PREVIEW, type: "previewed" },
        { type: "confirmed" },
        { receipt: RECEIPT, type: "answered" },
      ]),
    ).toStrictEqual(REQUESTED);
  });

  it("ends with the Node's words when it refuses the preview or the confirmation", () => {
    expect(
      run([{ type: "asked" }, { text: "The Node said no.", type: "refused" }]),
    ).toStrictEqual(FAILED);
    expect(
      nextRollback(CONFIRMING, { text: "The Node said no.", type: "refused" }),
    ).toStrictEqual(FAILED);
  });

  it("asks again from a finished flow, and from nowhere else", () => {
    [NO_ROLLBACK, FAILED, REQUESTED].forEach((flow) => {
      expect(nextRollback(flow, { type: "asked" })).toStrictEqual(PREVIEWING);
    });
    [PREVIEWING, REVIEW, CONFIRMING].forEach((flow) => {
      expect(nextRollback(flow, { type: "asked" })).toBe(flow);
    });
  });

  it("lets a person cancel a review and dismiss an outcome, but not a command in flight", () => {
    [REVIEW, FAILED, REQUESTED].forEach((flow) => {
      expect(nextRollback(flow, { type: "cancelled" })).toStrictEqual(
        NO_ROLLBACK,
      );
    });
    [PREVIEWING, CONFIRMING].forEach((flow) => {
      expect(nextRollback(flow, { type: "cancelled" })).toBe(flow);
    });
  });

  it("changes nothing for an event that does not fit the step", () => {
    const early: readonly [RollbackFlow, RollbackEvent][] = [
      [NO_ROLLBACK, { preview: PREVIEW, type: "previewed" }],
      [NO_ROLLBACK, { type: "confirmed" }],
      [PREVIEWING, { type: "confirmed" }],
      [REVIEW, { receipt: RECEIPT, type: "answered" }],
      [REVIEW, { text: "Late.", type: "refused" }],
      [REQUESTED, { text: "Late.", type: "refused" }],
    ];
    early.forEach(([flow, event]) => {
      expect(nextRollback(flow, event)).toBe(flow);
    });
  });

  it("is busy while a command is in flight", () => {
    expect(
      [NO_ROLLBACK, PREVIEWING, REVIEW, CONFIRMING, FAILED, REQUESTED].map(
        isBusy,
      ),
    ).toStrictEqual([false, true, false, true, false, false]);
  });
});
