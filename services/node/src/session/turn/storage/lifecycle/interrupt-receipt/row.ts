import { Schema } from "effect";

export const interruptReceiptRowSchema = Schema.Struct({
  actorId: Schema.String,
  aggregateRevision: Schema.BigInt,
  createdAt: Schema.String,
  eventCursor: Schema.BigInt,
  method: Schema.String,
  receiptId: Schema.String,
  requestDigest: Schema.String,
  resultJson: Schema.String,
  targetId: Schema.String,
  targetType: Schema.String,
});
