import { openNodeBridge } from "@maiaos/sdk/node/effect";
import { Duration, Effect, Schedule } from "effect";

import { RemoteCommand } from "../../command/index.js";
import { renderBridgeScript } from "../../host/index.js";
import { RemoteInstallError } from "../step/index.js";

import { NotReadyYet } from "./readiness.js";
import {
  checkSessionsBack,
  describeLost,
  LIVE_STATE_LIST,
  readFailure,
  type SessionStates,
} from "./recovery.js";

const SESSION_PAGE = 100;
const MAXIMUM_SESSION_PAGES = 50;
const SESSIONS_DEADLINE = Duration.seconds(120);

const sessionFailure = (message: string) =>
  new RemoteInstallError({ code: "not_ready", message });

const tooManySessions = new RemoteInstallError({
  code: "step_failed",
  message: "Too many live Sessions to check.",
});

type SessionLister = (
  parameters: {
    readonly afterCursor?: string;
    readonly limit: number;
    readonly states: typeof LIVE_STATE_LIST;
  },
  options: { readonly messageId: string },
) => Effect.Effect<
  {
    readonly items: readonly { readonly id: string; readonly state: string }[];
    readonly nextCursor?: string;
  },
  unknown
>;

type PageRead = {
  readonly cursor?: string;
  readonly page: number;
  readonly states: Map<string, string>;
};

/** Reads the pages one after another into `states`, up to the page bound. */
export const readPages = (
  list: SessionLister,
  read: PageRead,
): Effect.Effect<SessionStates, RemoteInstallError> =>
  read.page >= MAXIMUM_SESSION_PAGES
    ? Effect.fail(tooManySessions)
    : list(
        {
          limit: SESSION_PAGE,
          states: LIVE_STATE_LIST,
          ...(read.cursor === undefined ? {} : { afterCursor: read.cursor }),
        },
        { messageId: `update-sessions-${String(read.page)}` },
      ).pipe(
        Effect.mapError(readFailure),
        Effect.flatMap((result) => {
          result.items.forEach((item) => read.states.set(item.id, item.state));
          return result.nextCursor === undefined
            ? Effect.succeed(read.states)
            : readPages(list, {
                ...read,
                cursor: result.nextCursor,
                page: read.page + 1,
              });
        }),
      );

/**
 * Every live Session the Node lists, by ID, through the bridge the update
 * already trusts; Ended Sessions do not count, whatever their number.
 * A Node that does not answer, or lists more than the bound, fails; the
 * result is never a partial list.
 */
export const readSessionStates = (
  launcherPath: string,
): Effect.Effect<SessionStates, RemoteInstallError, RemoteCommand> =>
  Effect.scoped(
    Effect.gen(function* () {
      const command = yield* RemoteCommand;
      const handle = yield* command.spawn(renderBridgeScript(launcherPath));
      const bridge = yield* openNodeBridge(handle);
      return yield* readPages(
        (parameters, options) =>
          bridge.client.listSessions(parameters, options),
        { page: 0, states: new Map<string, string>() },
      );
    }),
  ).pipe(
    Effect.mapError((error: unknown) =>
      error instanceof RemoteInstallError ? error : readFailure(error),
    ),
  );

const sessionsPending = (
  before: readonly string[],
  after: SessionStates,
): Effect.Effect<void, NotReadyYet | RemoteInstallError> => {
  const check = checkSessionsBack(before, after);
  if (check._tag === "Lost") {
    return Effect.fail(sessionFailure(describeLost(check.problems)));
  }
  return check._tag === "Back"
    ? Effect.void
    : Effect.fail(
        new NotReadyYet({
          message: `${String(check.pending.length)} Sessions are still recovering.`,
        }),
      );
};

/**
 * A read that did not answer yet waits like a Session still recovering; any
 * other failure ends the wait. This runs on the read alone: a lost Session
 * is also `not_ready`, and `sessionsPending` fails it after this mapping, so
 * it never retries.
 */
const retryableRead = (error: RemoteInstallError) =>
  error.code === "not_ready"
    ? new NotReadyYet({ message: error.message })
    : error;

/** Keeps the latest reason the Sessions were not checked, for the deadline's message. */
const noteReason =
  (last: { reason: string }) => (error: NotReadyYet | RemoteInstallError) =>
    error._tag === "NotReadyYet"
      ? Effect.sync(() => {
          last.reason = error.message;
        })
      : Effect.void;

const withSessionsDeadline = <TContext>(
  check: Effect.Effect<void, RemoteInstallError, TContext>,
  last: { reason: string },
) =>
  check.pipe(
    Effect.timeoutOrElse({
      duration: SESSIONS_DEADLINE,
      orElse: () =>
        Effect.fail(
          sessionFailure(
            `Sessions did not recover within the deadline. Last check: ${last.reason}`,
          ),
        ),
    }),
  );

/**
 * Waits until every Session in `before` is alive again under its own ID. A
 * Session that is missing, failed or stopped fails the update at once; one
 * still recovering gets until the deadline, and so does a Node whose list
 * does not answer yet (a busy host, a restart under load). The deadline's
 * message keeps the last reason the check was not done.
 */
export const awaitSessionsBack = (
  launcherPath: string,
  before: readonly string[],
  read: typeof readSessionStates = readSessionStates,
): Effect.Effect<void, RemoteInstallError, RemoteCommand> =>
  before.length === 0
    ? Effect.void
    : Effect.suspend(() => {
        const last = { reason: "no read finished before the deadline" };
        return withSessionsDeadline(
          read(launcherPath).pipe(
            Effect.mapError(retryableRead),
            Effect.flatMap((after) => sessionsPending(before, after)),
            Effect.tapError(noteReason(last)),
            Effect.retry({
              schedule: Schedule.spaced(Duration.seconds(2)),
              while: (error) => error._tag === "NotReadyYet",
            }),
            Effect.catchTag("NotReadyYet", (error) =>
              Effect.fail(sessionFailure(error.message)),
            ),
          ),
          last,
        );
      });
