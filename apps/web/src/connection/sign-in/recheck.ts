import { nextCompactId } from "@maiaos/client-core/id-generator";
import { type LocalNodeClient, MaiaClientError } from "@maiaos/sdk";
import { Duration, Effect } from "effect";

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

/** Waits before the next check, after `attempt` checks found no answer; the connection's waits tell the page, and Retry now cuts them short. */
export type CheckWait = (
  attempt: number,
  wait: Duration.Duration,
) => Effect.Effect<void>;

/** Waits the whole wait and tells no one. */
const sleepWait: CheckWait = (_attempt, wait) => Effect.sleep(wait);

/** The wait after the `attempt`-th check: `firstWait`, doubling each check. */
const waitAfter = (firstWait: Duration.Input, attempt: number) =>
  Duration.millis(Duration.toMillis(firstWait) * 2 ** (attempt - 1));

/**
 * After a 401, checks the session again with backoff until the Node answers
 * (the session holds), refuses `REFUSALS_TO_SIGN_OUT` times in a row (it
 * ended), or stays unreachable for `MAX_CHECKS` checks (it holds: the page's
 * reads show the Node offline meanwhile). A Node that does not answer
 * between two refusals does not reset the count. `wait` waits between two
 * checks, `firstWait` and then twice as long each time.
 */
export const recheckSession = (
  check: Effect.Effect<Check>,
  wait: CheckWait = sleepWait,
  firstWait: Duration.Input = FIRST_RECHECK,
): Effect.Effect<Recheck> => {
  const from = (attempt: number, refusals: number): Effect.Effect<Recheck> =>
    check.pipe(
      Effect.flatMap((found) => {
        const count = countAfter(refusals, found);
        if (count >= REFUSALS_TO_SIGN_OUT) return Effect.succeed("ended");
        if (found === "answered" || attempt >= MAX_CHECKS)
          return Effect.succeed("holds");
        return wait(attempt, waitAfter(firstWait, attempt)).pipe(
          Effect.andThen(from(attempt + 1, count)),
        );
      }),
    );
  return from(1, 0);
};
