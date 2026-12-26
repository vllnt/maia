import { Effect } from "effect";

import { makeNodeRuntimeError } from "../../../runtime/errors/index.js";
import {
  sessionCreateResultFromCommand,
  sessionStartResultFromCommand,
} from "../../storage/index.js";

export const decodePersistedSessionCreation = Effect.fn(
  "Session.decodePersistedCreation",
)(
  (
    commandId: string,
    persisted: Parameters<typeof sessionCreateResultFromCommand>[1],
  ) =>
    Effect.try({
      catch: () =>
        makeNodeRuntimeError(
          "storage_corrupt",
          "The persisted session creation result is invalid.",
        ),
      try: () => sessionCreateResultFromCommand(commandId, persisted),
    }),
);

export const decodePersistedSessionStart = Effect.fn(
  "Session.decodePersistedStart",
)(
  (
    commandId: string,
    persisted: Parameters<typeof sessionStartResultFromCommand>[1],
  ) =>
    Effect.try({
      catch: () =>
        makeNodeRuntimeError(
          "storage_corrupt",
          "The persisted session start result is invalid.",
        ),
      try: () => sessionStartResultFromCommand(commandId, persisted),
    }),
);
