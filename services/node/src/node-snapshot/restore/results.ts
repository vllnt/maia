import {
  type NodeSnapshotRestoreConfirmResult,
  nodeSnapshotRestoreConfirmResultSchema,
} from "@maiaos/protocol";
import { Effect, Schema } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";

export const conflict = (message: string) =>
  makeNodeRuntimeError("storage_conflict", message);

const decodeJson = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Unknown),
);

const invalidReceipt = () =>
  makeNodeRuntimeError(
    "storage_corrupt",
    "The recorded restore receipt is invalid.",
  );

/** The applied result a restore receipt recorded, replayed. */
export const appliedResult = (
  resultJson: string,
): Effect.Effect<NodeSnapshotRestoreConfirmResult, NodeRuntimeError> =>
  decodeJson(resultJson).pipe(
    Effect.mapError(invalidReceipt),
    Effect.flatMap((value) => {
      const decoded = nodeSnapshotRestoreConfirmResultSchema.safeParse(value);
      return decoded.success
        ? Effect.succeed({ ...decoded.data, replayed: true })
        : Effect.fail(invalidReceipt());
    }),
  );
