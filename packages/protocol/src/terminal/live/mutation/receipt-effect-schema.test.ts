import assert from "node:assert/strict";

import { describe, test } from "vitest";

import { liveTerminalMutationReceiptSchema } from "../index.js";
import { createReceipt } from "../testing/running-terminal.js";

describe("live terminal contract", () => {
  test("requires operation-specific native acknowledgement facts", () => {
    const writeReceipt = {
      ...createReceipt,
      commandId: "command_write_01",
      method: "terminal.input.write",
      mutationSequence: 2,
      nativeAcknowledgement: {
        acceptedBytes: 4,
        byteLength: 4,
        fact: "pty_master_all_bytes_accepted",
        inputId: "input_01",
        inputSequence: 1,
        sha256:
          "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      },
      nativeOperationSequence: 2,
      operation: "write",
      receiptId: "receipt_write_01",
      terminalRevision: "2",
    } as const;
    assert.deepEqual(
      liveTerminalMutationReceiptSchema.parse(writeReceipt),
      writeReceipt,
    );
    assert.equal(
      liveTerminalMutationReceiptSchema.safeParse({
        ...writeReceipt,
        nativeAcknowledgement: { fact: "accepted" },
      }).success,
      false,
    );
  });
});
