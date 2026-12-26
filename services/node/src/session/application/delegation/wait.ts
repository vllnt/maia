import type {
  SessionShowResult,
  SessionWaitParameters,
  SessionWaitResult,
} from "@maiaos/protocol";
import { Clock, Duration, Effect } from "effect";

import type { NodeRuntimeError } from "../../../runtime/errors/index.js";

/** How often a wait rereads its Session; a wait never holds longer than asked. */
const WAIT_POLL_MILLISECONDS = 200;

type WaitDatabase = {
  readonly showSession: (
    sessionId: string,
  ) => Effect.Effect<SessionShowResult, NodeRuntimeError>;
};

/** One read of the Session; a read that does not end the wait pauses before the next. */
const read = (
  database: WaitDatabase,
  parameters: SessionWaitParameters,
  deadline: number,
) =>
  Effect.gen(function* () {
    const { session } = yield* database.showSession(parameters.sessionId);
    const satisfied =
      parameters.states?.includes(session.state) === true ||
      (session.activity !== undefined &&
        parameters.activities?.includes(session.activity) === true);
    const remaining = deadline - (yield* Clock.currentTimeMillis);
    const ended = satisfied || remaining <= 0;
    if (!ended)
      yield* Effect.sleep(
        Duration.millis(Math.min(WAIT_POLL_MILLISECONDS, remaining)),
      );
    return {
      ended,
      result: { method: "session.wait" as const, satisfied, session },
    };
  });

/** Reads again in place until a read ends the wait. */
const poll = (
  database: WaitDatabase,
  parameters: SessionWaitParameters,
  deadline: number,
): Effect.Effect<SessionWaitResult, NodeRuntimeError> =>
  Effect.repeat(read(database, parameters, deadline), {
    until: ({ ended }) => ended,
  }).pipe(Effect.map(({ result }) => result));

/**
 * Holds one request until the Session is in one of the asked states or activities or the bounded
 * wait ends; the caller repeats it to wait longer. A missing Session fails
 * like `session.show`.
 */
export const waitSession = Effect.fn("Session.wait")(function* (
  database: WaitDatabase,
  parameters: SessionWaitParameters,
): Effect.fn.Return<SessionWaitResult, NodeRuntimeError> {
  const deadline =
    (yield* Clock.currentTimeMillis) + parameters.waitMilliseconds;
  return yield* poll(database, parameters, deadline);
});
