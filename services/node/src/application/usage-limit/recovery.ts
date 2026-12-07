import { SESSION_PAUSED_ERROR_CODE } from "@maiaos/protocol";
import { Effect, Schedule } from "effect";

import { nodeAutomationActorId } from "../../node-automation/index.js";
import {
  sendTurnRequest,
  type TurnRequestServices,
} from "../../session/turn/application/index.js";
import type { NodeDatabaseResource } from "../../storage/database/index.js";

type UsageLimitDatabase = Pick<
  NodeDatabaseResource,
  "deferUsageLimit" | "dueUsageLimitTurns" | "expireUsageLimitSnoozes"
>;

type DueSend = Effect.Success<UsageLimitDatabase["dueUsageLimitTurns"]>[number];

const replayDue = (
  database: UsageLimitDatabase,
  turns: TurnRequestServices,
  { parameters, turnId }: DueSend,
) =>
  sendTurnRequest(
    turns,
    { method: "turn.send", parameters },
    {
      actorId: nodeAutomationActorId("usage-limit", parameters.sessionId),
      usageLimitTurnId: turnId,
    },
  ).pipe(
    Effect.catch((error) =>
      database.deferUsageLimit({
        retry: error.retryable || error.code === SESSION_PAUSED_ERROR_CODE,
        sessionId: parameters.sessionId,
        turnId,
      }),
    ),
  );

/** Check the durable schedule on startup and once a second. */
export const startUsageLimitRecovery = (
  database: UsageLimitDatabase,
  turns: TurnRequestServices,
) =>
  database.expireUsageLimitSnoozes.pipe(
    Effect.andThen(database.dueUsageLimitTurns),
    Effect.flatMap((due) =>
      Effect.forEach(due, (send) => replayDue(database, turns, send), {
        discard: true,
      }),
    ),
    Effect.catch((error) =>
      Effect.logWarning("maia.node.usage_limit_recovery_failed", {
        code: error.code,
      }),
    ),
    Effect.repeat(Schedule.spaced("1 second")),
    Effect.forkScoped,
    Effect.asVoid,
  );
