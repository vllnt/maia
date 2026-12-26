"use client";

import { useEffect, useRef } from "react";

import { Effect } from "effect";

import type { SettingsChange } from "../..";
import { useShellSource } from "../../frame";

import { type Undo, useUndo } from "./undo-host";

/** The frame's source, and a ref to its latest value for a call that goes out after the Undo window. */
const useLatestSource = () => {
  const source = useShellSource();
  const latest = useRef(source);
  useEffect(() => {
    latest.current = source;
  }, [source]);
  return { latest, source };
};

type Titled = { readonly id: string; readonly title: string };

/** The archive toast's words, while the archive waits and once the Node made it. */
const archivedLabel = (session: Titled) => `Archived “${session.title}”`;

/**
 * Restores an archived Session (`session.unarchive`) through the source of
 * that moment and shows its row again. A refusal shows the Node's words with
 * Try again.
 */
const restoreWith = (
  latest: { readonly current: ReturnType<typeof useShellSource> },
  undo: undefined | Undo,
  session: Titled,
) => {
  undo?.reveal(session.id);
  latest.current?.sessions?.unarchive(session.id, (text) => {
    undo?.failed(undefined, {
      label: `“${session.title}” was not restored`,
      retry: () => {
        restoreWith(latest, undo, session);
      },
      text,
    });
  });
};

/**
 * Archive with Undo for a Session the Node lists: the row leaves at once,
 * and `session.archive` goes out when the toast ends, through the source of
 * that moment. Once the Node archived it, the toast offers Undo for 5 s
 * more, which restores it (`session.unarchive`), unless another action took
 * the toast. A refusal puts the row back and shows the Node's words with
 * Try again. None where the source cannot archive.
 */
export const useArchiveSession = () => {
  const { latest, source } = useLatestSource();
  const undo = useUndo();
  if (source?.archive === undefined || undo === undefined) return;
  const archived = (session: Titled) => () => {
    if (!undo.idle() || latest.current?.sessions === undefined) return;
    undo.offer({
      commit: Effect.void,
      label: archivedLabel(session),
      onUndo: () => {
        restoreWith(latest, undo, session);
      },
    });
  };
  const archive = (session: Titled) => {
    undo.offer({
      commit: Effect.sync(() => {
        latest.current?.archive?.(
          session.id,
          (text) => {
            undo.failed(session.id, {
              label: `“${session.title}” was not archived`,
              retry: () => {
                archive(session);
              },
              text,
            });
          },
          archived(session),
        );
      }),
      hides: session.id,
      label: archivedLabel(session),
    });
  };
  return archive;
};

/** A Node Inbox item a person marks Done or snoozes, with the title its toast names. */
export type HeldItem = {
  readonly id: string;
  readonly revision: string;
  readonly title: string;
};

/**
 * Done (`inbox.settle`) and Snooze (`inbox.snooze`) with Undo, like
 * Archive: the item leaves every list at once and the call goes out when
 * the toast ends. A refusal puts it back with the Node's words and Try
 * again. None where the source cannot change an item.
 */
export const useInboxActions = () => {
  const { latest, source } = useLatestSource();
  const undo = useUndo();
  if (source?.inbox === undefined || undo === undefined) return;
  type Inbox = NonNullable<typeof source.inbox>;
  const hold = (
    item: HeldItem,
    words: { readonly done: string; readonly refused: string },
    send: (inbox: Inbox, onFailed: (text: string) => void) => void,
  ) => {
    undo.offer({
      commit: Effect.sync(() => {
        const inbox = latest.current?.inbox;
        if (inbox === undefined) return;
        send(inbox, (text) => {
          undo.failed(item.id, {
            label: words.refused,
            retry: () => {
              hold(item, words, send);
            },
            text,
          });
        });
      }),
      hides: item.id,
      label: words.done,
    });
  };
  return {
    settle: (item: HeldItem) => {
      hold(
        item,
        {
          done: `Done: “${item.title}”`,
          refused: `“${item.title}” was not marked done`,
        },
        (inbox, onFailed) => {
          inbox.settle(item, onFailed);
        },
      );
    },
    snooze: (item: HeldItem, until: string) => {
      hold(
        item,
        {
          done: `Snoozed “${item.title}” until tomorrow`,
          refused: `“${item.title}” was not snoozed`,
        },
        (inbox, onFailed) => {
          inbox.snooze(item, until, onFailed);
        },
      );
    },
  };
};

/**
 * Rename, Pin, Restore and the next turn's model and effort for a listed
 * Session, sent at once (each undoes with another action). A refusal tells
 * `onFailed`, so the caller can put its row back, and shows the Node's
 * words with Try again. None where the source cannot.
 */
export const useSessionEdits = () => {
  const { latest, source } = useLatestSource();
  const sessions = source?.sessions;
  const undo = useUndo();
  if (sessions === undefined) return;
  const refused =
    (label: string, retry: () => void, onFailed?: () => void) =>
    (text: string) => {
      onFailed?.();
      undo?.failed(undefined, { label, retry, text });
    };
  const edits = {
    pin: (
      session: { readonly id: string; readonly title: string },
      pinned: boolean,
    ) => {
      sessions.pin(
        session.id,
        pinned,
        refused(
          `“${session.title}” was not ${pinned ? "pinned" : "unpinned"}`,
          () => {
            edits.pin(session, pinned);
          },
        ),
      );
    },
    rename: (
      session: { readonly id: string; readonly title: string },
      title: string,
      onFailed?: () => void,
    ) => {
      sessions.rename(
        session.id,
        title,
        refused(
          `“${session.title}” was not renamed`,
          () => {
            edits.rename(session, title, onFailed);
          },
          onFailed,
        ),
      );
    },
    restore: (session: Titled) => {
      restoreWith(latest, undo, session);
    },
    settings: (
      session: { readonly id: string; readonly title: string },
      change: SettingsChange,
      onSettled: () => void,
    ) => {
      const callbacks = {
        onDone: onSettled,
        onFailed: (text: string) => {
          onSettled();
          undo?.failed(undefined, {
            label: `“${session.title}” kept its model and effort`,
            retry: () => {
              edits.settings(session, change, onSettled);
            },
            text,
          });
        },
      };
      sessions.settings(session.id, change, callbacks);
    },
  };
  return edits;
};
