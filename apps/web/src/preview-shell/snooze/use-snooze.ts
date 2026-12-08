"use client";

import { useEffect, useRef } from "react";

import { Effect } from "effect";

import { useUndo } from "../attention";
import { useShellSource } from "../frame";

import { wakeWordsOf } from "./choices";

import type { SessionRow } from "..";

type Titled = { readonly id: string; readonly title: string };

type Sessions = NonNullable<
  NonNullable<ReturnType<typeof useShellSource>>["sessions"]
>;

type Undo = ReturnType<typeof useUndo>;

/** Ends the person's snooze of a Session; a refusal shows the Node's words with Try again. */
const wakeWith = (sessions: Sessions, undo: Undo, session: Titled) => {
  sessions.snooze(session.id, undefined, {
    onFailed: (text) => {
      undo?.failed(undefined, {
        label: `“${session.title}” was not unsnoozed`,
        retry: () => {
          wakeWith(sessions, undo, session);
        },
        text,
      });
    },
  });
};

/** Snoozes a Session until then; once the Node took it, a toast offers Undo, which ends the snooze, unless another action holds the toast. */
const snoozeWith = (
  sessions: Sessions,
  undo: Undo,
  { session, until }: { readonly session: Titled; readonly until: string },
) => {
  sessions.snooze(session.id, until, {
    onDone: () => {
      if (undo?.idle() !== true) return;
      undo.offer({
        commit: Effect.void,
        label: `Snoozed “${session.title}” until ${wakeWordsOf(until)}`,
        onUndo: () => {
          wakeWith(sessions, undo, session);
        },
      });
    },
    onFailed: (text) => {
      undo?.failed(undefined, {
        label: `“${session.title}” was not snoozed`,
        retry: () => {
          snoozeWith(sessions, undo, { session, until });
        },
        text,
      });
    },
  });
};

/**
 * Snooze and Unsnooze for a listed Session, sent at once. Once the Node
 * snoozed it, a toast says until when and offers Undo. A refusal shows the
 * Node's words with Try again. None where the source cannot.
 */
export const useSessionSnooze = () => {
  const sessions = useShellSource()?.sessions;
  const undo = useUndo();
  if (sessions === undefined) return;
  return {
    snooze: (session: Titled, until: string) => {
      snoozeWith(sessions, undo, { session, until });
    },
    wake: (session: Titled) => {
      wakeWith(sessions, undo, session);
    },
  };
};

/** A mark-read refusal says nothing: the next read that lists the Session unread marks it again. */
const ignoreRefusal = () => {
  // Nothing to show.
};

/**
 * Marks the Session on screen read for the person whenever the Node lists
 * it unread and no turn runs in it, so what arrived while it showed never
 * stays unread, without a write for each record of a running turn.
 */
export const useReadOnView = (
  session: Pick<SessionRow, "id" | "status" | "unread"> | undefined,
) => {
  const read = useShellSource()?.sessions?.read;
  const latest = useRef(read);
  useEffect(() => {
    latest.current = read;
  }, [read]);
  const id = session?.id;
  const due = session?.unread === true && session.status !== "running";
  useEffect(() => {
    if (id === undefined || !due) return;
    latest.current?.(id, ignoreRefusal);
  }, [due, id]);
};
