import * as Schema from "effect/Schema";

import { commandReceiptEffectSchema } from "../../command-receipt/effect-schema.js";
import {
  aggregateRevisionEffectSchema,
  protocolIdentifierEffectSchema,
} from "../../envelope/effect-schema.js";
import { sessionEffectSchema } from "../effect-schema.js";

/**
 * Restores an archived Session at its current revision: it comes back
 * stopped, and a coding Session's worktree becomes active again while the
 * Node has not pruned it.
 */
export const sessionUnarchiveParametersEffectSchema = Schema.Struct({
  commandId: protocolIdentifierEffectSchema,
  expectedRevision: aggregateRevisionEffectSchema,
  sessionId: protocolIdentifierEffectSchema,
});

export const sessionUnarchiveResultEffectSchema = Schema.Struct({
  delivery: Schema.Literals(["new", "duplicate"]),
  method: Schema.Literal("session.unarchive"),
  receipt: commandReceiptEffectSchema,
  session: sessionEffectSchema,
}).check(
  Schema.makeFilter(
    (result) =>
      result.receipt.method === result.method &&
      result.receipt.target.type === "session" &&
      result.receipt.target.id === result.session.id &&
      result.session.archivedAt === undefined,
    { expected: "an unarchived Session matching its unarchive receipt" },
  ),
);

export const sessionUnarchiveRequestEffectSchema = Schema.Struct({
  method: Schema.Literal("session.unarchive"),
  parameters: sessionUnarchiveParametersEffectSchema,
});
