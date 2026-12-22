import { useEffect, useState } from "react";

import type { LocalNodeClient, Session } from "@maiaos/sdk";
import { Duration, Effect } from "effect";

import {
  type Fault,
  launchEffect,
  type NodeChanges,
  readOnce,
  useHost,
  watchChanges,
} from "../../../../host/index.js";
import {
  FaultNotice,
  type Loaded,
  Loading,
} from "../../../../records/index.js";
import { Heading, Moment, ProjectScope } from "../../../../screens/index.js";
import { type HeldTasks, readHeldTasks } from "../held-tasks-view/index.js";
import { RowTasks } from "../held-tasks-view/index.js";

import { runsOn, SessionDetail, useFocusWhen } from "./detail.js";
import { StaleNotice } from "./transcript.js";
import { pollSeconds } from "./use-transcript.js";

/**
 * How often the list reads the Node again on its own, in seconds: the net
 * for a host without a change feed, or a change the feed missed. A change of
 * a Session or a board task wakes the list sooner (`LIST_CHANGES`).
 */
export const SESSIONS_POLL_SECONDS = 10;

/** The record types whose changes the list shows: the Sessions, and the board tasks they hold. */
export const LIST_CHANGES = ["session", "board_task"] as const;

/** The most Sessions one read asks for: the page size the Node serves. */
export const SESSIONS_LIMIT = 100;

/** The Sessions one read returned, with the tasks they hold as the same poll read them. */
export type SessionsSnapshot = {
  readonly items: readonly Session[];
  /** Why the latest read failed, while the list comes from an earlier read. */
  readonly stale?: Fault;
  /** The held tasks of the Project: the fault of their read leaves the Sessions as they are. */
  readonly tasks: HeldTasks;
  /** Whether the Node holds more Sessions than the ones listed. */
  readonly truncated: boolean;
};

/** The Sessions of a Project as a screen shows them: loading, the latest read, or why there is none. */
export type SessionsState = Loaded<SessionsSnapshot>;

const LOADING: SessionsState = { status: "loading" };

/** One read as the screen shows it, and the list to keep when the next read fails. */
type Next = {
  readonly fault?: Fault;
  readonly kept?: SessionsSnapshot;
  readonly state: SessionsState;
};

/** What the list reads through: the SDK client, and the Node's change feed when the host has one. */
export type SessionsHost = {
  readonly changes?: NodeChanges;
  readonly client: LocalNodeClient;
};

/** Where a list reads from and reports to, and the next change it waits on between reads. */
type Source = {
  readonly client: LocalNodeClient;
  readonly emit: (state: SessionsState) => void;
  readonly nextChange: Effect.Effect<void>;
  readonly projectId: string;
};

const follow = (
  source: Source,
  kept?: SessionsSnapshot,
): Effect.Effect<never> =>
  Effect.all(
    [
      readOnce((options) =>
        source.client.listSessions(
          { limit: SESSIONS_LIMIT, projectId: source.projectId },
          options,
        ),
      ),
      readHeldTasks(source.client, source.projectId),
    ],
    { concurrency: "unbounded" },
  ).pipe(
    Effect.match({
      onFailure: (fault): Next => ({
        fault,
        ...(kept === undefined ? {} : { kept }),
        state:
          kept === undefined
            ? { status: fault }
            : { status: "ready", value: { ...kept, stale: fault } },
      }),
      onSuccess: ([{ items, nextCursor }, tasks]): Next => {
        const value = { items, tasks, truncated: nextCursor !== undefined };
        return { kept: value, state: { status: "ready", value } };
      },
    }),
    Effect.flatMap(({ fault, kept: next, state }) =>
      Effect.sync(() => {
        source.emit(state);
      }).pipe(
        Effect.andThen(
          Effect.race(
            Effect.sleep(
              Duration.seconds(pollSeconds(fault, SESSIONS_POLL_SECONDS)),
            ),
            source.nextChange,
          ),
        ),
        Effect.andThen(() => follow(source, next)),
      ),
    ),
  );

/**
 * The program behind `useSessions`: it reports `loading`, reads the Project's
 * Sessions and, in the same read, the tasks they hold, and reports what the
 * Node answered. It reads again once the Node's change feed reports a change
 * of a Session or a board task (settled by `CHANGE_SETTLE`), and at the
 * latest after `SESSIONS_POLL_SECONDS` (`REFUSED_POLL_SECONDS` after a Node
 * that lacks or refuses the Sessions read), until interruption ends it. A
 * failed Sessions read before any list reports its fault; after one, it keeps
 * the last list and marks it `stale`. A failed task read never fails the
 * read: its fault rides in the snapshot.
 */
export const followSessions = (
  host: SessionsHost,
  projectId: string,
  emit: (state: SessionsState) => void,
): Effect.Effect<never> =>
  Effect.gen(function* () {
    emit(LOADING);
    const nextChange = yield* watchChanges(
      host.client,
      host.changes,
      LIST_CHANGES,
    );
    return yield* follow({ client: host.client, emit, nextChange, projectId });
  }).pipe(Effect.scoped);

/** The Sessions of one Project while the component stays mounted; a change of Project shows `loading` again. */
export const useSessions = (projectId: string): SessionsState => {
  const { changes, client } = useHost();
  const [state, setState] = useState<SessionsState>(LOADING);
  useEffect(
    () =>
      launchEffect(
        followSessions(
          changes === undefined ? { client } : { changes, client },
          projectId,
          setState,
        ),
      ),
    [changes, client, projectId],
  );
  return state;
};

const SessionRow = ({
  focus,
  onSelect,
  selected,
  session,
  tasks,
}: {
  readonly focus: boolean;
  readonly onSelect: (sessionId: string) => void;
  readonly selected: boolean;
  readonly session: Session;
  readonly tasks: HeldTasks;
}) => {
  const row = useFocusWhen<HTMLButtonElement>(focus);
  return (
    <li>
      <button
        aria-current={selected ? "true" : undefined}
        className="session-row"
        onClick={() => {
          onSelect(session.id);
        }}
        ref={row}
        type="button"
      >
        <span className="session-row-title">{session.title ?? session.id}</span>
        <span className="session-state" data-state={session.state}>
          {session.state}
        </span>
        <span className="session-row-fact">{runsOn(session)}</span>
        {session.worktree === undefined ? null : (
          <span className="session-row-fact">
            Branch <code>{session.worktree.branch}</code>
          </span>
        )}
        <span className="session-row-fact">
          Updated <Moment iso={session.updatedAt} />
        </span>
        <RowTasks sessionId={session.id} tasks={tasks} />
      </button>
    </li>
  );
};

/**
 * The Sessions of a state: a list of buttons, an empty state, or why there is
 * none. The row of `focusId` takes focus, for the person who came back to the
 * list from that Session.
 */
export const SessionListView = ({
  focusId,
  onSelect,
  selectedId,
  state,
}: {
  readonly focusId?: string;
  readonly onSelect: (sessionId: string) => void;
  readonly selectedId?: string;
  readonly state: SessionsState;
}) => {
  if (state.status === "loading") return <Loading what="Sessions" />;
  if (state.status !== "ready")
    return (
      <FaultNotice
        fault={state.status}
        unavailable="The Node must serve session.list."
      />
    );
  const { items, stale, tasks, truncated } = state.value;
  return (
    <>
      {stale === undefined ? null : (
        <StaleNotice fault={stale} what="the Sessions list" />
      )}
      {truncated ? (
        <p className="notice" data-state="truncated" role="status">
          Showing the first {SESSIONS_LIMIT} Sessions. The Node holds more.
        </p>
      ) : null}
      {items.length === 0 ? (
        <p className="empty">No Sessions in this Project yet.</p>
      ) : (
        <ul aria-label="Sessions" className="session-list">
          {items.map((session) => (
            <SessionRow
              focus={session.id === focusId}
              key={session.id}
              onSelect={onSelect}
              selected={session.id === selectedId}
              session={session}
              tasks={tasks}
            />
          ))}
        </ul>
      )}
    </>
  );
};

const Workbench = ({ projectId }: { readonly projectId: string }) => {
  const sessions = useSessions(projectId);
  const [selectedId, setSelectedId] = useState<string | undefined>();
  const [returnedId, setReturnedId] = useState<string | undefined>();
  return (
    <div
      className="sessions-layout"
      data-view={selectedId === undefined ? "list" : "detail"}
    >
      <div className="sessions-list-pane">
        <SessionListView
          onSelect={(sessionId) => {
            setReturnedId(undefined);
            setSelectedId(sessionId);
          }}
          state={sessions}
          {...(returnedId === undefined ? {} : { focusId: returnedId })}
          {...(selectedId === undefined ? {} : { selectedId })}
        />
      </div>
      <div className="sessions-detail-pane">
        {selectedId === undefined ? (
          <p className="empty">Choose a Session to read it.</p>
        ) : (
          <>
            <button
              className="sessions-back"
              onClick={() => {
                setReturnedId(selectedId);
                setSelectedId(undefined);
              }}
              type="button"
            >
              Back to Sessions
            </button>
            <SessionDetail
              focusHeading
              key={selectedId}
              sessionId={selectedId}
              {...(sessions.status === "ready"
                ? { tasks: sessions.value.tasks }
                : {})}
            />
          </>
        )}
      </div>
    </div>
  );
};

/** The Sessions screen: pick a Project, see its Sessions live, and open one to read and write to it. */
export const SessionsScreen = () => (
  <>
    <Heading
      summary="The Sessions of a Project: their state and branch, and each one's live transcript."
      title="Sessions"
    />
    <ProjectScope noun="Sessions">
      {(projectId) => <Workbench key={projectId} projectId={projectId} />}
    </ProjectScope>
  </>
);
