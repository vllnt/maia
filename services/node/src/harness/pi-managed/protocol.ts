import {
  type ManagedPiWorkerEvent,
  ManagedPiWorkerProtocolError,
  parseManagedPiWorkerEvent,
} from "@maiaos/agent-harness/managed-worker/protocol";
import { Effect } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors.js";

export const decodeManagedPiWorkerEvent = (
  line: string,
): Effect.Effect<ManagedPiWorkerEvent, NodeRuntimeError> =>
  Effect.try({
    catch: (error) =>
      makeNodeRuntimeError(
        "frame_invalid",
        error instanceof ManagedPiWorkerProtocolError
          ? error.message
          : "The managed Pi worker event is invalid.",
      ),
    try: () => parseManagedPiWorkerEvent(line),
  });
