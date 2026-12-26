import { Schema } from "effect";
import { describe, expect, it } from "vitest";

import { interruptReceiptRowSchema } from "./index.js";

const decode = Schema.decodeUnknownSync(interruptReceiptRowSchema);

const row = {
  actorId: "actor_local_user",
  aggregateRevision: 3n,
  createdAt: "2026-08-10T08:00:00.000Z",
  eventCursor: 7n,
  method: "turn.interrupt",
  receiptId: "receipt_1",
  requestDigest: "digest_1",
  resultJson: "{}",
  targetId: "turn_1",
  targetType: "turn",
};

describe("a stored interrupt receipt row", () => {
  it("decodes a row whose revision and cursor SQLite read as big integers", () => {
    expect(decode(row)).toMatchObject({
      aggregateRevision: 3n,
      eventCursor: 7n,
    });
  });

  it("refuses a row that lost a field or reads its revision as text", () => {
    const { receiptId: _receiptId, ...partial } = row;
    expect(() => decode(partial)).toThrow();
    expect(() => decode({ ...row, aggregateRevision: "3" })).toThrow();
  });
});
