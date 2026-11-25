"use client";

import { useCallback, useMemo } from "react";

import { EmptyState, Heading, Skeleton } from "@vllnt/ui";
import { Effect } from "effect";

import { Composer, type HarnessOption, listHarnesses } from "../composer";
import type { Fault } from "../connection";
import { type Loaded, useFollowed, useResource } from "../host";
import { breadcrumb } from "../navigation";
import { projectLabel, useProjectScope } from "../projects";
import { type SessionEntry, titleOf } from "../session-state";
import { useSelection, useSessionsScope } from "../sessions";
import { readStream, type Stream, Transcript } from "../stream";
import { RightPane } from "../threads";
import { TopBar } from "../top-bar";

import { usePane } from "./use-pane";

/** How long the transcript waits after an answer before it reads again. */
const TRANSCRIPT_EVERY = "3 seconds";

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

/** The centre of a Session: its transcript, then the composer that answers it. */
const Conversation = ({
  entry,
  harnesses,
  onSent,
  stream,
}: {
  readonly entry: SessionEntry;
  readonly harnesses: Loaded<readonly HarnessOption[], Fault>;
  readonly onSent: () => void;
  readonly stream: Loaded<Stream, Fault>;
}) => (
  <>
    <Transcript
      {...(entry.session.executor === undefined
        ? {}
        : { executor: entry.session.executor.kind })}
      stream={stream}
    />
    <Composer
      harnesses={harnesses}
      onSent={onSent}
      session={entry.session}
      {...(stream.status === "ready" && stream.value.activeTurn !== undefined
        ? { turn: stream.value.activeTurn }
        : {})}
    />
  </>
);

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
  const program = useMemo(
    () => (focusedId === undefined ? NO_STREAM : readStream(focusedId)),
    [focusedId],
  );
  const { refresh: refreshStream, state: stream } = useFollowed(
    program,
    "offline",
    { every: TRANSCRIPT_EVERY },
  );
  const harnesses = useResource(listHarnesses, "offline");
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
            <Conversation
              entry={focused}
              harnesses={harnesses}
              onSent={reload}
              stream={stream}
            />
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
