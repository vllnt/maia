import type {
  SessionShowResult,
  SessionWaitParameters,
  SessionWaitResult,
} from "@maiaos/protocol";
import { Clock, Duration, Effect } from "effect";

import type { NodeRuntimeError } from "../../runtime/errors/index.js";

/** How often a wait rereads its Session; a wait never holds longer than asked. */
const WAIT_POLL_MILLISECONDS = 200;

type WaitDatabase = {
  readonly showSession: (
    sessionId: string,
  ) => Effect.Effect<SessionShowResult, NodeRuntimeError>;
};

const poll = (
  database: WaitDatabase,
  parameters: SessionWaitParameters,
  deadline: number,
): Effect.Effect<SessionWaitResult, NodeRuntimeError> =>
  Effect.gen(function* () {
    const { session } = yield* database.showSession(parameters.sessionId);
    const satisfied =
      parameters.states?.includes(session.state) === true ||
      (session.activity !== undefined &&
        parameters.activities?.includes(session.activity) === true);
    const remaining = deadline - (yield* Clock.currentTimeMillis);
    if (satisfied || remaining <= 0)
      return { method: "session.wait" as const, satisfied, session };
    yield* Effect.sleep(
      Duration.millis(Math.min(WAIT_POLL_MILLISECONDS, remaining)),
    );
    return yield* poll(database, parameters, deadline);
  });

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
