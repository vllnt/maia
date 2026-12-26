import { Schema } from "effect";

import {
  makeNodeRuntimeError,
  NodeRuntimeError,
} from "../../../runtime/errors/index.js";

export const decodePrimaryCheckout = (
  row: unknown,
  workspaceRevision: string,
): string => {
  try {
    const decoded = Schema.decodeUnknownSync(
      Schema.Struct({ path: Schema.String, revision: Schema.BigInt }),
    )(row);
    if (decoded.revision.toString() !== workspaceRevision) {
      throw makeNodeRuntimeError(
        "storage_conflict",
        "The workspace changed before the session was started.",
        true,
      );
    }
    return decoded.path;
  } catch (error) {
    if (error instanceof NodeRuntimeError) throw error;
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The session primary checkout is invalid.",
    );
  }
};
