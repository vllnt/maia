import { MAX_INTERACTION_RESULT_BYTES } from "@maiaos/protocol";
import { Schema } from "effect";

import { makeNodeRuntimeError } from "../../runtime/errors/index.js";
import { sqlitePolicy } from "../../storage/schema/index.js";

import type { InteractionStoreContext } from "./contract.js";

export const MAX_PENDING_INTERACTIONS_PER_SESSION = 8;
// Reserve at most one quarter of the profile budget, allowing four
// result-sized slots per retained record for payloads, receipts and overhead.
export const MAX_RETAINED_INTERACTIONS = Math.floor(
  sqlitePolicy.maximumDatabaseBytes / (16 * MAX_INTERACTION_RESULT_BYTES),
);
export const MAX_SESSION_INTERACTIONS = Math.floor(
  MAX_RETAINED_INTERACTIONS / 4,
);
const capacitySchema = Schema.Struct({
  pending: Schema.Number,
  retained: Schema.Number,
  sessionRetained: Schema.Number,
});
const decodeCapacity = Schema.decodeUnknownSync(capacitySchema);

export const requireInteractionCapacity = (
  context: InteractionStoreContext,
  sessionId: string,
): void => {
  const capacity = decodeCapacity(
    context.database
      .prepare(
        `SELECT
    (SELECT count(*) FROM interactions) AS retained,
    (SELECT count(*) FROM interactions WHERE session_id = ?) AS sessionRetained,
    (SELECT count(*) FROM interactions i WHERE session_id = ? AND (expires_at IS NULL OR expires_at > ?)
      AND NOT EXISTS (SELECT 1 FROM interaction_resolutions r WHERE r.interaction_id = i.interaction_id)) AS pending`,
      )
      .get(sessionId, sessionId, context.now),
  );
  if (capacity.pending >= MAX_PENDING_INTERACTIONS_PER_SESSION)
    throw makeNodeRuntimeError(
      "saturated",
      "The Session already has eight pending interactions.",
    );
  if (
    capacity.retained >= MAX_RETAINED_INTERACTIONS ||
    capacity.sessionRetained >= MAX_SESSION_INTERACTIONS
  )
    throw makeNodeRuntimeError(
      "saturated",
      "The retained interaction history budget is full. Existing records are preserved.",
    );
};
