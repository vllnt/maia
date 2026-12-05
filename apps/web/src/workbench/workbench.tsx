"use client";

import { useCallback, useMemo } from "react";

import { EmptyState, Heading, Skeleton } from "@vllnt/ui";
import { Effect } from "effect";

import { Composer } from "../composer";
import { type Fault, FAULT_MESSAGES, followSession } from "../connection";
import { type Loaded, useFollowed } from "../host";
import { breadcrumb } from "../navigation";
import type { TurnState } from "../preview-shell";
import { Transcript } from "../preview-shell/conversation";
import { projectLabel, useProjectScope } from "../projects";
import { type SessionEntry, titleOf } from "../session-state";
import {
  type ProjectSessions,
  useSelection,
  useSessionsScope,
} from "../sessions";
import { conversationOf } from "../shell-data";
import {
  hasHistory,
  makeHeldHistories,
  readStream,
  type Stream,
} from "../stream";
import { RightPane } from "../threads";
import { TopBar } from "../top-bar";

import { usePane } from "./use-pane";

/** How long the transcript waits after an answer before it reads again, while the Session's stream is down. */
const TRANSCRIPT_EVERY = "3 seconds";

/** The transcript reads again at each new item of its Session; none reads with no Session. */
const paceOf = (sessionId: string | undefined) =>
  sessionId === undefined
    ? {}
    : {
        ...followSession(sessionId, TRANSCRIPT_EVERY),
        // A transcript the Node held back (busy, or failed) reads again every 3 seconds until it gives one.
        unsettled: ({ fault }: Stream) => fault !== undefined,
      };

/** The transcript of no Session: nothing, and no turn. */
const NO_STREAM = Effect.succeed<Stream>({ messages: [], queued: 0 });

/** What the centre shows when it has no Session to show. */
const Nothing = ({
  loading,
  title,
}: {
  readonly loading: boolean;
  readonly title: string;
}) =>
  loading ? (
    <div
      aria-busy="true"
      aria-label="Loading Sessions"
      className="space-y-3 p-4"
      role="status"
    >
      <Skeleton className="h-10 w-full" />
      <Skeleton className="h-10 w-full" />
    </div>
  ) : (
    <EmptyState
      className="m-4"
      description="Starting a Session from the app arrives in a later version."
      title={title}
    />
  );

const IDLE: TurnState = { kind: "idle" };

/** A Session's own title among the Sessions the page read, by id; none for one it did not read or one with no title. */
const titleIn =
  (sessions: Loaded<ProjectSessions, Fault>) =>
  (sessionId: string): string | undefined =>
    sessions.status === "ready"
      ? [...sessions.value.byProject.values()]
          .flat()
          .find(({ session }) => session.id === sessionId)?.session.title
      : undefined;

/** A quiet line in the transcript's place: why there is no transcript, or that it has no message yet. */
const Note = ({ children }: { readonly children: string }) => (
  <p
    className="mx-auto w-full max-w-3xl px-4 py-4 text-muted-foreground"
    role="status"
  >
    {children}
  </p>
);

/**
 * The Session's transcript in the conversation's own renderer: the
 * person's messages, the replies and the tools the agent ran, with Markdown
 * and code. A read the Node refused says why in its place.
 */
export const SessionTranscript = ({
  sourceTitle,
  stream,
}: {
  /** The title of the Session a handoff came from, for its line. */
  readonly sourceTitle?: (sessionId: string) => string | undefined;
  readonly stream: Loaded<Stream, Fault>;
}) => {
  if (stream.status === "loading")
    return (
      <div
        aria-busy="true"
        aria-label="Loading messages"
        className="mx-auto w-full max-w-3xl space-y-3 px-4 py-4"
        role="status"
      >
        <Skeleton className="h-5 w-2/3" />
        <Skeleton className="h-5 w-1/2" />
      </div>
    );
  if (stream.status === "failed")
    return <Note>{FAULT_MESSAGES[stream.fault]}</Note>;
  const { activeTurn, fault, messages } = stream.value;
  if (fault !== undefined) return <Note>{FAULT_MESSAGES[fault]}</Note>;
  if (messages.length === 0) return <Note>No messages yet.</Note>;
  return (
    <Transcript
      messages={conversationOf(messages, [], sourceTitle)}
      turn={
        activeTurn === undefined
          ? IDLE
          : { kind: "working", turnId: activeTurn.id }
      }
    />
  );
};

/** The centre of a Session: its transcript, then the composer that answers it. */
const Conversation = ({
  entry,
  onSent,
  stream,
}: {
  readonly entry: SessionEntry;
  readonly onSent: () => void;
  readonly stream: Loaded<Stream, Fault>;
}) => {
  const { sessions } = useSessionsScope();
  const sourceTitle = useMemo(() => titleIn(sessions), [sessions]);
  return (
    <>
      <SessionTranscript sourceTitle={sourceTitle} stream={stream} />
      <Composer
        onSent={onSent}
        session={entry.session}
        {...(stream.status === "ready" && stream.value.activeTurn !== undefined
          ? { turn: stream.value.activeTurn }
          : {})}
      />
    </>
  );
};

/**
 * The Sessions page: the centre pane (top bar, transcript, composer) beside
 * the right pane (Threads and Details). The centre shows the Project's major
 * Session, or the one the address drills into. The panes read from the Node
 * and render; every change goes to the Node and the screen reads again.
 */
export const Workbench = () => {
  const { projects } = useProjectScope();
  const { refresh: refreshSessions, sessions } = useSessionsScope();
  const { active, focused, isMajor, now, threads } = useSelection();
  const { close, open, pick, toggle } = usePane();
  const focusedId = focused?.session.id;
  const history = focused !== undefined && hasHistory(focused.session);
  const histories = useMemo(() => makeHeldHistories(), []);
  const program = useMemo(
    () =>
      focusedId === undefined
        ? NO_STREAM
        : readStream(focusedId, history, histories),
    [focusedId, histories, history],
  );
  const pace = useMemo(() => paceOf(focusedId), [focusedId]);
  const { refresh: refreshStream, state: stream } = useFollowed(
    program,
    "offline",
    pace,
  );
  const reload = useCallback(() => {
    refreshStream();
    refreshSessions();
  }, [refreshSessions, refreshStream]);
  const loading =
    projects.status === "loading" || sessions.status === "loading";
  const crumbs = breadcrumb({
    fallback: projectLabel(projects, active),
    ...(active === undefined ? {} : { project: active }),
    ...(isMajor || focused === undefined
      ? {}
      : { sessionTitle: titleOf(focused) }),
  });
  return (
    <div className="flex min-h-0 min-w-0 flex-1">
      <div className="flex min-w-0 flex-1 flex-col">
        <TopBar
          crumbs={crumbs}
          pane={{ onMenu: close, onToggle: toggle, open }}
        />
        <main className="flex min-h-0 flex-1 flex-col" id="main">
          <Heading className="sr-only" level={1}>
            Maia
          </Heading>
          {focused === undefined ? (
            <Nothing
              loading={loading}
              title={active === undefined ? "No Project" : "No Sessions yet"}
            />
          ) : (
            <Conversation entry={focused} onSent={reload} stream={stream} />
          )}
        </main>
      </div>
      <RightPane
        {...(focused === undefined ? {} : { focused })}
        isMajor={isMajor}
        now={now}
        onChanged={reload}
        onClose={close}
        onPick={pick}
        open={open}
        {...(active === undefined ? {} : { projectId: active.id })}
        threads={threads}
      />
    </div>
  );
};
