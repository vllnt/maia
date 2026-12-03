import type { TurnCancelParameters, TurnCancelResult } from "@maiaos/protocol";
import type { Effect } from "effect";

import type { NodeRuntimeError } from "../../../runtime/errors/index.js";
import type { NodeDatabaseResource } from "../../../storage/database/index.js";
import { turnCancelRequestDigest } from "../storage/index.js";

export const LOCAL_USER_ACTOR_ID = "actor_local_user";

export type TurnQueueDatabase = Pick<
  NodeDatabaseResource,
  "cancelTurn" | "editTurn" | "promoteTurn" | "readTurnQueue"
>;

export const cancelQueuedTurnRequest = (
  database: TurnQueueDatabase,
  parameters: TurnCancelParameters,
): Effect.Effect<TurnCancelResult, NodeRuntimeError> =>
  database.cancelTurn({
    actorId: LOCAL_USER_ACTOR_ID,
    parameters,
    requestDigest: turnCancelRequestDigest(parameters),
  });
