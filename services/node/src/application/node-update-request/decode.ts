import { Schema } from "effect";

import { updatePolicySchema } from "../../remote/update/index.js";
import type { PersistedCommandResult } from "../../storage/journal/index.js";

export const decodePause = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({ reason: Schema.optionalKey(Schema.String) }),
  ),
);

export const decodeRollback = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({ from: Schema.String, node: Schema.String }),
  ),
);

export const decodeApply = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      from: Schema.String,
      node: Schema.String,
      to: Schema.String,
    }),
  ),
);

export const decodePolicyChange = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Struct({ value: updatePolicySchema })),
);

export const receiptOf = (stored: PersistedCommandResult) => ({
  receiptId: stored.receiptId,
  replayed: stored.duplicate,
  revision: stored.aggregateRevision,
});
