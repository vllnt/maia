import { Effect } from "effect";
import { constUndefined } from "effect/Function";

import {
  Connection,
  FAULT_MESSAGES,
  readNode,
  type WriteFailure,
  writeNode,
} from "../../connection";
import type { SessionControl } from "../../preview-shell";

/** A goal a pause can hold: an open one (active or blocked), or one a pause holds now, with its revision. */
type OpenGoal = {
  readonly revision: string;
  readonly state: NonNullable<SessionControl["goal"]>;
};

const isOpen = (state: string): state is OpenGoal["state"] =>
  state === "active" || state === "blocked" || state === "paused";

/**
 * Forgets the answers the page holds for `method` (`goal.show`,
 * `session.show`) before `read`: every read here either decides what the
 * Pause bar offers or names the revision a write sends, and a goal or
 * Session can move inside the answer life of a read from before.
 */
const readNow = <TValue, TError>(
  method: string,
  read: Effect.Effect<TValue, TError, Connection>,
) =>
  Effect.flatMap(Effect.service(Connection), ({ forgetReadsOf }) =>
    Effect.andThen(forgetReadsOf(method), read),
  );

/** The Session's open goal, with the revision a pause or a resume names; none for a Session without one. */
const readGoal = (sessionId: string) =>
  readNow(
    "goal.show",
    readNode((client, options) => client.showGoal({ sessionId }, options)),
  ).pipe(
    Effect.map(({ goal }): OpenGoal | undefined =>
      goal !== null && isOpen(goal.state)
        ? { revision: goal.revision, state: goal.state }
        : undefined,
    ),
  );

/** The Session as the Node holds it now, with the revision a resume names. */
const readSession = (sessionId: string) =>
  readNow(
    "session.show",
    readNode((client, options) => client.showSession({ sessionId }, options)),
  );

/** The goal, or none when the Node does not let this page read it: such a goal offers no Pause and holds no pause to lift. */
const readGoalOrNone = (sessionId: string) =>
  readGoal(sessionId).pipe(Effect.orElseSucceed(constUndefined));

/**
 * Where a Session stands for Pause and Resume: stopped or not, as the page
 * read it, and its open goal (`goal.show`). The page reads this again when
 * the listed goal moves, so it asks the Node rather than reuse a held answer.
 */
export const readControl = (
  sessionId: string,
  stopped: boolean,
): Effect.Effect<SessionControl, never, Connection> =>
  readGoalOrNone(sessionId).pipe(
    Effect.map((goal): SessionControl =>
      goal === undefined ? { stopped } : { goal: goal.state, stopped },
    ),
  );

/** What `session.pause.preview` sealed: the confirmation repeats each field. */
export type SealedPause = {
  readonly commandId: string;
  readonly expectedRevision: string;
  readonly inputDigest: string;
  readonly proof: string;
  readonly sessionId: string;
  readonly turns: readonly unknown[];
  readonly validUntil: string;
};

export const NO_GOAL: WriteFailure = {
  text: "This Session has no open goal to pause. Set one first, or stop the running turn.",
};

/**
 * Asks the Node what pausing the Session would stop
 * (`session.pause.preview` at the goal's revision). Nothing changes yet.
 */
export const previewPause = (
  sessionId: string,
): Effect.Effect<SealedPause, WriteFailure, Connection> =>
  readGoal(sessionId).pipe(
    Effect.mapError((fault): WriteFailure => ({ text: FAULT_MESSAGES[fault] })),
    Effect.flatMap((goal) =>
      goal === undefined || goal.state === "paused"
        ? Effect.fail(NO_GOAL)
        : writeNode((client, { commandId, options }) =>
            client.call(
              "session.pause.preview",
              { commandId, expectedRevision: goal.revision, sessionId },
              options,
            ),
          ),
    ),
  );

/**
 * Confirms the pause the person read (`session.pause.confirm`), under the
 * preview's own command id: a retry reconciles with the first receipt and
 * stops nothing twice.
 */
export const confirmPause = (sealed: SealedPause) =>
  writeNode(
    (client, { commandId, options }) =>
      client.call(
        "session.pause.confirm",
        {
          commandId,
          expectedRevision: sealed.expectedRevision,
          inputDigest: sealed.inputDigest,
          proof: sealed.proof,
          sessionId: sealed.sessionId,
          validUntil: sealed.validUntil,
        },
        options,
      ),
    sealed.commandId,
  ).pipe(Effect.asVoid);

export const UNREAD: WriteFailure = {
  text: "The Node did not say where the Session stands. Try again.",
};

/** Lifts a pause: the goal moves back to active at its revision (`goal.transition`). */
const liftPause = (sessionId: string, goal: OpenGoal | undefined) =>
  goal?.state === "paused"
    ? writeNode((client, { commandId, options }) =>
        client.transitionGoal(
          {
            commandId,
            expectedRevision: goal.revision,
            sessionId,
            state: "active",
          },
          options,
        ),
      ).pipe(Effect.asVoid)
    : Effect.void;

/** The states `session.resume` starts again from: a Session the person stopped, or one whose runtime failed. */
const RESUMABLE: ReadonlySet<string> = new Set(["failed", "stopped"]);

/** A recovering Session whose relaunch the Node stopped retrying: it waits for a resume. */
export const recoveryStopped = (session: {
  readonly recovery?: unknown;
  readonly state: string;
}): boolean => session.state === "recovering" && session.recovery !== undefined;

/**
 * Starts a stopped or failed Session again on its own thread (`session.resume`
 * at its revision), and a recovering one whose relaunch the Node stopped retrying.
 */
const startAgain = (session: {
  readonly id: string;
  readonly recovery?: unknown;
  readonly revision: string;
  readonly state: string;
}) =>
  RESUMABLE.has(session.state) || recoveryStopped(session)
    ? writeNode((client, { commandId, options }) =>
        client.resumeSession(
          {
            commandId,
            expectedRevision: session.revision,
            sessionId: session.id,
          },
          options,
        ),
      ).pipe(Effect.map(({ session }) => session.revision))
    : Effect.succeed(session.revision);

/**
 * Resumes a Session: lifts its pause, then starts it again when it
 * stopped or failed. A Session neither paused, stopped nor failed stays as
 * the Node holds it.
 */
export const resumeControl = (
  sessionId: string,
): Effect.Effect<string, WriteFailure, Connection> =>
  Effect.all([readGoalOrNone(sessionId), readSession(sessionId)], {
    concurrency: "unbounded",
  }).pipe(
    Effect.mapError(() => UNREAD),
    Effect.flatMap(([goal, { session }]) =>
      Effect.andThen(liftPause(sessionId, goal), startAgain(session)),
    ),
  );

/**
 * Retry on a Session whose runtime failed: `session.resume` at its revision.
 * Unlike Resume it never lifts a pause: the goal keeps its state.
 */
export const retryControl = (
  sessionId: string,
): Effect.Effect<void, WriteFailure, Connection> =>
  readSession(sessionId).pipe(
    Effect.mapError(() => UNREAD),
    Effect.flatMap(({ session }) => startAgain(session)),
    Effect.asVoid,
  );
