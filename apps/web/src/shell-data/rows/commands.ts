import { Effect } from "effect";

import {
  type Connection,
  FAULT_MESSAGES,
  readNode,
  type WriteFailure,
  writeNode,
} from "../../connection";
import { type Attempt, type RunEnd, startSession } from "../../new-session";
import type { SessionCreateFields } from "../../preview-shell/conversation/picker";
import type { InboxTarget, MustReadText } from "../../preview-shell/frame";
import { GOAL_LABEL, type GoalStart } from "../goals";

import { OWNER_LABEL, WEB_OWNER } from "./project";

/** The Session's revision now: `turn.interrupt` takes it, not the turn's own. */
const sessionRevisionOf = (sessionId: string) =>
  readNode((client, options) =>
    client.showSession({ sessionId }, options),
  ).pipe(
    Effect.map(({ session }) => session.revision),
    Effect.mapError((): WriteFailure => ({
      text: "The Node did not say where the Session stands.",
    })),
  );

/**
 * Stops the displayed turn of a Session (`turn.interrupt` on
 * the active turn `turn.queue.list` names, at the Session's revision). No
 * matching active turn: nothing to do.
 */
export const stopTurn = (
  sessionId: string,
  turnId: string,
): Effect.Effect<void, WriteFailure, Connection> =>
  readNode((client, options) =>
    client.listTurnQueue({ sessionId }, options),
  ).pipe(
    Effect.mapError((): WriteFailure => ({
      text: "The Node did not say which turn runs.",
    })),
    Effect.flatMap(({ activeTurn }) =>
      activeTurn?.id === turnId
        ? sessionRevisionOf(sessionId).pipe(
            Effect.flatMap((revision) =>
              writeNode((client, { commandId, options }) =>
                client.interruptTurn(
                  {
                    commandId,
                    expectedRevision: revision,
                    turnId,
                  },
                  options,
                ),
              ),
            ),
            Effect.asVoid,
          )
        : Effect.void,
    ),
  );

/**
 * What starting a Session from the shell gives: its id, or the words of the
 * step that stopped it with the attempt a retry resumes, so the Node answers
 * the same commands and makes no second Session.
 */
export type Started =
  | { readonly attempt?: Attempt; readonly failed: string }
  | { readonly sessionId: string };

/** The shell shows where a start ended, not each step on the way. */
const ignoreProgress = () => {
  // Nothing to show until the start ends.
};

const startedOf = (end: RunEnd): Started =>
  end.status === "started"
    ? { sessionId: end.session.sessionId }
    : {
        ...(end.attempt === undefined ? {} : { attempt: end.attempt }),
        failed: `${end.failure.step} ${end.failure.text}`,
      };

/**
 * What the shell starts: a first message in a Project, with the picker's
 * `session.create` fields (executor, account, model, effort, permission,
 * worktree) and labels when it gives some.
 */
export type Start = SessionCreateFields & {
  readonly labels?: Readonly<Record<string, string>>;
  readonly projectId: string;
  /** The attempt a start that stopped left: the retry picks its plan up. */
  readonly resume?: Attempt;
  readonly text: string;
};

/**
 * Starts a Session of a Project with its first message, through the
 * New Session flow (`session.create`, `session.start`, `turn.send`). No
 * executor named: the Node picks.
 */
export const startIn = ({
  labels,
  projectId,
  resume,
  text,
  ...fields
}: Start) =>
  startSession(
    {
      ...(resume === undefined ? {} : { resume }),
      input: {
        projectId,
        session: {
          ...fields,
          ...(labels === undefined ? {} : { labels }),
        },
        split: "whole",
        text,
      },
    },
    ignoreProgress,
  ).pipe(Effect.map(startedOf));

/**
 * Starts the Project's manager with its first message: a top-level
 * orchestrator labelled with its owner, the D-201 slot, which the Node
 * titles `<project> · <owner>`.
 */
export const startManager = ({
  labels: _labels,
  projectId,
  resume,
  text,
  ...fields
}: Start) =>
  startSession(
    {
      ...(resume === undefined ? {} : { resume }),
      input: {
        projectId,
        session: {
          ...fields,
          labels: { [OWNER_LABEL]: WEB_OWNER },
          role: "orchestrator",
        },
        split: "whole",
        text,
      },
    },
    ignoreProgress,
  ).pipe(Effect.map(startedOf));

/** The longest claim the protocol grants: Start holds the goal this long while its Session works. */
const START_LEASE_SECONDS = 3600;

/** Claims a goal's task at its revision for the longest lease (`board.task.claim`). */
const claimGoal = ({ revision, taskId }: GoalStart) =>
  writeNode((client, { commandId, options }) =>
    client.claimBoardTask(
      {
        commandId,
        expectedRevision: revision,
        leaseSeconds: START_LEASE_SECONDS,
        taskId,
      },
      options,
    ),
  );

/** Gives a claim back (`board.task.release`); a refusal leaves it to lapse. */
const releaseGoal = (
  taskId: string,
  {
    claimToken,
    task,
  }: {
    readonly claimToken: string;
    readonly task: { readonly revision: string };
  },
) =>
  writeNode((client, { commandId, options }) =>
    client.releaseBoardTask(
      { claimToken, commandId, expectedRevision: task.revision, taskId },
      options,
    ),
  ).pipe(Effect.ignore);

/**
 * Turns a goal into a Session: claims the task, then starts a Session of
 * its Project labelled with the task through the New Session flow. A start
 * that stops releases the claim and fails with the step's words. The Node
 * takes a claimant's Session from that Session's own credential alone, so
 * the claim is the person's and the label links the Session.
 */
export const startGoal = (goal: GoalStart) =>
  Effect.gen(function* () {
    const claimed = yield* claimGoal(goal);
    const started = yield* startIn({
      ...(goal.executor === undefined ? {} : { executor: goal.executor }),
      labels: { [GOAL_LABEL]: goal.taskId },
      projectId: goal.projectId,
      text: goal.text,
    });
    if (!("failed" in started)) return started;
    yield* releaseGoal(goal.taskId, claimed);
    return yield* Effect.fail<WriteFailure>({ text: started.failed });
  });

/**
 * The text a must-read Inbox item holds (`inbox.show`). It never fails: a
 * read the Node refused is a text that says why.
 */
export const readMustRead = (
  itemId: string,
): Effect.Effect<MustReadText, never, Connection> =>
  readNode((client, options) => client.showInboxItem({ itemId }, options)).pipe(
    Effect.map(({ markdown }): MustReadText =>
      markdown === undefined
        ? { status: "failed", text: "This item holds no text to read." }
        : { markdown, status: "ready" },
    ),
    Effect.catch((error) =>
      Effect.succeed<MustReadText>({
        status: "failed",
        text: FAULT_MESSAGES[error],
      }),
    ),
  );

/** Marks an Inbox item done (`inbox.settle`). */
export const settleInbox = ({ id, revision }: InboxTarget) =>
  writeNode((client, { commandId, options }) =>
    client.settleInboxItem(
      { commandId, expectedRevision: revision, itemId: id },
      options,
    ),
  );

/** Snoozes an Inbox item until `until` (`inbox.snooze`); it reads open again then. */
export const snoozeInbox = ({ id, revision }: InboxTarget, until: string) =>
  writeNode((client, { commandId, options }) =>
    client.snoozeInboxItem(
      { commandId, expectedRevision: revision, itemId: id, until },
      options,
    ),
  );
