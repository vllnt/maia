import type {
  Turn,
  TurnShowResult,
  TurnWaitParameters,
  TurnWaitResult,
} from "@maiaos/protocol";
import { Clock, Duration, Effect } from "effect";

import type { NodeRuntimeError } from "../../../runtime/errors/index.js";

/** How often a wait rereads its turns; a wait never holds longer than asked. */
const WAIT_POLL_MILLISECONDS = 200;

type WaitDatabase = {
  readonly showTurn: (
    turnId: string,
  ) => Effect.Effect<TurnShowResult, NodeRuntimeError>;
};

type WaitItem = TurnWaitResult["turns"][number];

const SETTLED_STATES = new Set<Turn["state"]>([
  "completed",
  "failed",
  "interrupted",
  "outcome-unknown",
]);

const compact = (turn: Turn): WaitItem => ({
  ...("failureReason" in turn ? { failureReason: turn.failureReason } : {}),
  ...("failure" in turn && turn.failure !== undefined
    ? { failure: turn.failure }
    : {}),
  id: turn.id,
  revision: turn.revision,
  sessionId: turn.sessionId,
  state: turn.state,
  updatedAt: turn.updatedAt,
});

const isSatisfied = (
  mode: TurnWaitParameters["mode"],
  turns: readonly Turn[],
): boolean =>
  mode === "all"
    ? turns.every((turn) => SETTLED_STATES.has(turn.state))
    : turns.some((turn) => SETTLED_STATES.has(turn.state));

const readTurns = (database: WaitDatabase, turnIds: readonly string[]) =>
  Effect.forEach(turnIds, (turnId) =>
    database.showTurn(turnId).pipe(Effect.map(({ turn }) => turn)),
  );

type WaitInput = {
  readonly database: WaitDatabase;
  readonly deadline: number;
  readonly parameters: TurnWaitParameters;
  readonly turnIds: readonly string[];
};

/** One read of the turns; a read that does not end the wait pauses before the next. */
const read = (input: WaitInput) =>
  Effect.gen(function* () {
    const turns = yield* readTurns(input.database, input.turnIds);
    const satisfied = isSatisfied(input.parameters.mode, turns);
    const remaining = input.deadline - (yield* Clock.currentTimeMillis);
    const ended = satisfied || remaining <= 0;
    if (!ended)
      yield* Effect.sleep(
        Duration.millis(Math.min(WAIT_POLL_MILLISECONDS, remaining)),
      );
    return {
      ended,
      result: {
        method: "turn.wait" as const,
        satisfied,
        turns: turns.map(compact),
      },
    };
  });

/** Reads again in place until a read ends the wait. */
const poll = (
  input: WaitInput,
): Effect.Effect<TurnWaitResult, NodeRuntimeError> =>
  Effect.repeat(read(input), { until: ({ ended }) => ended }).pipe(
    Effect.map(({ result }) => result),
  );

/**
 * Holds one request until every (or any) listed turn settles or the bounded
 * wait ends; the caller repeats it to wait longer.
 */
export const waitTurns = Effect.fn("Turn.wait")(function* (
  database: WaitDatabase,
  parameters: TurnWaitParameters,
): Effect.fn.Return<TurnWaitResult, NodeRuntimeError> {
  const deadline =
    (yield* Clock.currentTimeMillis) + parameters.waitMilliseconds;
  return yield* poll({
    database,
    deadline,
    parameters,
    turnIds: [...new Set(parameters.turnIds)],
  });
});
