import {
  turnSchema,
  type TurnSendResult,
  turnSendResultSchema,
} from "@maiaos/protocol";
import { Schema } from "effect";

import { commandReceiptFromPersisted } from "../../../../../command-receipt/storage/index.js";
import {
  makeNodeRuntimeError,
  NodeRuntimeError,
} from "../../../../../runtime/errors/index.js";
import {
  findPersistedCommand,
  type PersistedCommandResult,
} from "../../../../../storage/journal/index.js";

import type { SendDatabase } from "./database.js";
import type { SendTurnInput } from "./input.js";

/** How a stored send reads back: the bare turn, or the turn beside the path it took. */
const storedNowDelivery = Schema.Struct({
  path: Schema.optional(Schema.Literals(["interrupt-restart", "native"])),
  sourceTurnId: Schema.optional(Schema.String),
  turn: Schema.optional(Schema.Unknown),
});
const decodeStoredNowDelivery = Schema.decodeUnknownSync(storedNowDelivery);

export const decodePersistedTurnSend = (
  commandId: string,
  result: PersistedCommandResult,
): TurnSendResult => {
  try {
    const stored: unknown = JSON.parse(result.resultJson);
    const { path, sourceTurnId, turn } = decodeStoredNowDelivery(stored);
    return turnSendResultSchema.parse({
      delivery: result.duplicate ? "duplicate" : "new",
      method: "turn.send",
      ...(path === undefined ? {} : { path }),
      receipt: commandReceiptFromPersisted(commandId, result),
      ...(sourceTurnId === undefined ? {} : { sourceTurnId }),
      turn: turnSchema.parse(turn ?? stored),
    });
  } catch (error) {
    if (error instanceof NodeRuntimeError) throw error;
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The persisted turn-send result is invalid.",
    );
  }
};

export const findExistingTurnSend = (
  database: SendDatabase,
  input: SendTurnInput,
): TurnSendResult | undefined => {
  const result = findPersistedCommand(database, {
    actorId: input.actorId,
    commandId: input.parameters.commandId,
    method: "turn.send",
    requestDigest: input.requestDigest,
  });
  return result === undefined
    ? undefined
    : decodePersistedTurnSend(input.parameters.commandId, result);
};
