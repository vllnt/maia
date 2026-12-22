import { type RefObject, useEffect, useRef } from "react";

import type { Session } from "@maiaos/sdk";

import { FaultNotice, Loading } from "../../../../records/index.js";
import { Meta, type MetaItem, Moment } from "../../../../screens/index.js";
import { GoalPanel } from "../../goal/index.js";
import type { HeldTasks } from "../held-tasks-view/index.js";
import { Composer } from "../held-tasks-view/index.js";
import { HeldTasksSection } from "../held-tasks-view/index.js";

import { TranscriptView } from "./transcript.js";
import { type TranscriptState, useTranscript } from "./use-transcript.js";

const SHORT_REVISION = 7;

/** What runs a Session: its executor (with the model it fixes), or the Agent definition it follows. */
export const runsOn = ({ agentDefinitionRef, executor }: Session): string => {
  if (executor !== undefined)
    return executor.model === undefined
      ? executor.kind
      : `${executor.kind} (${executor.model})`;
  return agentDefinitionRef === undefined
    ? "Not set"
    : `Agent ${agentDefinitionRef.key}`;
};

/** The branch, base and worktree state of a coding Session; none for a Session without a worktree. */
const worktreeFacts = ({ worktree }: Session): readonly MetaItem[] =>
  worktree === undefined
    ? []
    : [
        ["Branch", <code key="branch">{worktree.branch}</code>],
        [
          "Base",
          <code key="base">
            {worktree.baseRef} @{" "}
            {worktree.baseRevision.slice(0, SHORT_REVISION)}
          </code>,
        ],
        ["Worktree", worktree.state],
      ];

const failureFacts = ({ failure }: Session): readonly MetaItem[] =>
  failure === undefined ? [] : [["Failure", failure.message]];

const factsOf = (session: Session): readonly MetaItem[] => [
  ["Runs on", runsOn(session)],
  ...worktreeFacts(session),
  ...failureFacts(session),
  ["Updated", <Moment iso={session.updatedAt} key="updated" />],
];

/**
 * A ref whose element takes focus when `when` becomes true. Focus follows a
 * person's move to a view that replaces the one they acted in, whose control is
 * hidden or gone, so a keyboard or screen reader user is not left on the page.
 */
export const useFocusWhen = <TElement extends HTMLElement>(
  when: boolean,
): RefObject<null | TElement> => {
  const ref = useRef<TElement>(null);
  useEffect(() => {
    if (when) ref.current?.focus();
  }, [when]);
  return ref;
};

const Header = ({
  focus,
  session,
}: {
  readonly focus: boolean;
  readonly session: Session;
}) => {
  const heading = useFocusWhen<HTMLHeadingElement>(focus);
  return (
    <header className="session-header">
      <div className="session-title">
        <h2 ref={heading} tabIndex={-1}>
          {session.title ?? session.id}
        </h2>
        <p className="session-state" data-state={session.state}>
          {session.state}
        </p>
      </div>
      <Meta items={factsOf(session)} />
    </header>
  );
};

/**
 * A Session as its live transcript state shows it: the header with its state,
 * executor or Agent and worktree, the goal, the tasks it holds, the transcript
 * and the composer; or why there is none. `refresh` reads the Session again at
 * once, for the composer to call after a send or a steer.
 */
export const DetailView = ({
  focusHeading = false,
  refresh,
  sessionId,
  state,
  tasks,
}: {
  /** Whether the heading takes focus when it appears. */
  readonly focusHeading?: boolean;
  readonly refresh: () => void;
  readonly sessionId: string;
  readonly state: TranscriptState;
  /** The held tasks the Sessions list read: its fault shows in the section and leaves the rest of the detail. Absent: no section. */
  readonly tasks?: HeldTasks;
}) => {
  if (state.status === "loading") return <Loading what="Session" />;
  if (state.status !== "ready")
    return (
      <FaultNotice
        fault={state.status}
        unavailable="The Node must serve session.show, session.events.list and turn.show."
      />
    );
  const { runningTurnId, session } = state.value;
  return (
    <section aria-label="Session" className="session-detail">
      <Header focus={focusHeading} session={session} />
      <GoalPanel sessionId={sessionId} />
      {tasks === undefined ? null : (
        <HeldTasksSection sessionId={sessionId} tasks={tasks} />
      )}
      <TranscriptView snapshot={state.value} />
      <Composer
        refresh={refresh}
        {...(runningTurnId === undefined ? {} : { runningTurnId })}
        session={session}
      />
    </section>
  );
};

/** One Session: header (state, executor, worktree branch), goal, held tasks, live transcript and composer. */
export const SessionDetail = ({
  focusHeading = false,
  sessionId,
  tasks,
}: {
  /** Whether the heading takes focus when it appears: set it when the person opened this Session from a list. */
  readonly focusHeading?: boolean;
  readonly sessionId: string;
  /** The held tasks the Sessions list read; a Session opened outside that list passes none and shows no section. */
  readonly tasks?: HeldTasks;
}) => {
  const { refresh, state } = useTranscript(sessionId);
  return (
    <DetailView
      focusHeading={focusHeading}
      refresh={refresh}
      sessionId={sessionId}
      state={state}
      {...(tasks === undefined ? {} : { tasks })}
    />
  );
};
