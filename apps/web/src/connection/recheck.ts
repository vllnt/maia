import { nextCompactId } from "@maiaos/client-core/id-generator";
import { type LocalNodeClient, MaiaClientError } from "@maiaos/sdk";
import { type Duration, Effect, Ref, Schedule } from "effect";

/** What one check of the session found: the Node answered, refused the session, or did not answer. */
export type Check = "answered" | "refused" | "unreachable";

/** The Node's code for a request whose credential it did not accept. */
const AUTH_FAILED = "authentication_failed";

/**
 * The refusals in a row that prove the session ended. The Node answers 401
 * with this same code while it serves no panel (a restart, the private
 * listener), so one 401 proves nothing.
 */
export const REFUSALS_TO_SIGN_OUT = 4;

/** The wait before the second check; each next wait doubles (2, 4, 8 s: about 14 s in all). */
export const FIRST_RECHECK = "2 seconds";

/** Checks that find the Node unreachable before the page stops checking and keeps its sign-in. */
const MAX_CHECKS = 8;

/**
 * One read of `node.status`, as what it says about the session. A check the
 * caller gives up on aborts its request, so the transport frees it.
 */
export const checkSession = (client: LocalNodeClient): Effect.Effect<Check> =>
  nextCompactId("panel").pipe(
    Effect.flatMap((messageId) =>
      Effect.tryPromise({
        catch: (error) => error,
        try: (signal) => client.status({ messageId, signal }),
      }),
    ),
    Effect.match({
      onFailure: (error): Check =>
        error instanceof MaiaClientError &&
        error.remoteError?.code === AUTH_FAILED
          ? "refused"
          : "unreachable",
      onSuccess: (): Check => "answered",
    }),
  );

/** The refusals in a row after one more check: an answer clears them, a Node that did not answer keeps them. */
const countAfter = (count: number, found: Check): number => {
  if (found === "refused") return count + 1;
  return found === "answered" ? 0 : count;
};

/** What a recheck ends in: the session holds, or it ended. */
export type Recheck = "ended" | "holds";

/**
 * After a 401, checks the session again with backoff until the Node answers
 * (the session holds), refuses `REFUSALS_TO_SIGN_OUT` times in a row (it
 * ended), or stays unreachable for `MAX_CHECKS` checks (it holds: the page's
 * reads show the Node offline meanwhile). A Node that does not answer
 * between two refusals does not reset the count.
 */
export const recheckSession = (
  check: Effect.Effect<Check>,
  firstWait: Duration.Input = FIRST_RECHECK,
): Effect.Effect<Recheck> =>
  Effect.gen(function* () {
    const refusals = yield* Ref.make(0);
    const step = check.pipe(
      Effect.flatMap((found) =>
        Ref.updateAndGet(refusals, (count) => countAfter(count, found)).pipe(
          Effect.map((count) => ({ count, found })),
        ),
      ),
    );
    const last = yield* Effect.repeat(step, {
      schedule: Schedule.exponential(firstWait),
      times: MAX_CHECKS - 1,
      until: ({ count, found }) =>
        found === "answered" || count >= REFUSALS_TO_SIGN_OUT,
    });
    return last.count >= REFUSALS_TO_SIGN_OUT ? "ended" : "holds";
  });
