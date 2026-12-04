import { describe, expect, it } from "vitest";

import { MAIA_FEATURE_OPERATIONS } from "../feature/index.js";

import { LOCAL_NODE_REQUEST_METHODS } from "./node-api/index.js";
import {
  RECEIPT_LIST_FILTER_METHODS,
  RECEIPT_LIST_NON_FILTER_METHODS,
  receiptListHasEveryOwnReceipt,
  receiptListHasNoOtherReceipt,
} from "./receipt-list.js";

describe("receipt list method partition", () => {
  it("keeps a sorted filter and its complement over the whole catalog", () => {
    expect([
      receiptListHasEveryOwnReceipt,
      receiptListHasNoOtherReceipt,
    ]).toEqual([true, true]);
    expect(RECEIPT_LIST_FILTER_METHODS).toEqual(
      [...RECEIPT_LIST_FILTER_METHODS].toSorted(),
    );
    expect(RECEIPT_LIST_FILTER_METHODS).toHaveLength(154);
    expect(RECEIPT_LIST_NON_FILTER_METHODS).toHaveLength(192);
    expect(
      [
        ...RECEIPT_LIST_FILTER_METHODS,
        ...RECEIPT_LIST_NON_FILTER_METHODS,
      ].toSorted(),
    ).toEqual([...LOCAL_NODE_REQUEST_METHODS].toSorted());
    expect(
      new Set([
        ...RECEIPT_LIST_FILTER_METHODS,
        ...RECEIPT_LIST_NON_FILTER_METHODS,
      ]).size,
    ).toBe(LOCAL_NODE_REQUEST_METHODS.length);
  });

  it("classifies a described method by its own receipt, not its risk or receipt label", () => {
    MAIA_FEATURE_OPERATIONS.forEach(({ method, policy }) => {
      expect([
        method,
        (RECEIPT_LIST_FILTER_METHODS as readonly string[]).includes(method),
      ]).toEqual([method, policy.ownReceipt]);
    });
    expect(RECEIPT_LIST_FILTER_METHODS).toContain("approval.respond");
    expect(RECEIPT_LIST_NON_FILTER_METHODS).toEqual(
      expect.arrayContaining([
        "connection.system.confirm",
        "voice.managed-turn.confirm",
        "voice.pi.relay.reconcile",
      ]),
    );
    expect(
      MAIA_FEATURE_OPERATIONS.filter(
        ({ policy }) => policy.receipt === "required" && !policy.ownReceipt,
      ).map(({ method }) => method),
    ).toEqual([
      "voice.managed-turn.confirm",
      "session.fork.confirm",
      "session.switch.confirm",
      "turn.steer.confirm",
      "session.spawn.confirm",
      "connection.system.confirm",
      "session.command.send",
      "session.command.confirm",
    ]);
  });
});
