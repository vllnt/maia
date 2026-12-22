"use client";

import {
  createContext,
  type ReactNode,
  use,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import { Deferred, Effect, Fiber } from "effect";
import { createPortal } from "react-dom";

import type { SettingsChange } from "../..";
import { useShellSource, useToastSlot } from "../../frame";

import { holdThenCommit } from "./undo";

/** One action an Undo toast holds: what the toast says, the call it holds, and how the page takes it back. */
export type UndoOffer = {
  /** The real call: it goes out once the window ends, never after Undo. */
  readonly commit: Effect.Effect<void>;
  /** The Session the page hides while the action waits, so the list reads as done at once. */
  readonly hides?: string;
  readonly label: string;
  /** Puts the page back as the action found it. */
  readonly onUndo?: () => void;
};

type Held = UndoOffer & {
  readonly fiber: Fiber.Fiber<unknown>;
  readonly flush: Deferred.Deferred<boolean>;
  readonly id: number;
};

/** A refused action, with the Node's words and an optional retry. */
export type UndoFailure = {
  readonly label: string;
  readonly retry?: () => void;
  readonly text: string;
};

type Undo = {
  /** Puts back what an action hid (if anything), and says why the Node refused it. */
  readonly failed: (hides: string | undefined, failure: UndoFailure) => void;
  /** The Sessions held or archived on this page: the frame leaves them out. */
  readonly hidden: ReadonlySet<string>;
  /** Whether no action waits behind the toast now. */
  readonly idle: () => boolean;
  readonly offer: (offer: UndoOffer) => void;
  /** Shows a Session this page hid again: a person restored it. */
  readonly reveal: (id: string) => void;
};

const UndoContext = createContext<undefined | Undo>(undefined);

/** The toast's Undo for the held action, if any. */
const ToastContext = createContext<
  | undefined
  | {
      readonly dismiss: () => void;
      readonly failure?: UndoFailure;
      readonly held?: Held;
      readonly undo: () => void;
    }
>(undefined);

const NOTHING_HIDDEN: ReadonlySet<string> = new Set();

const without = (set: ReadonlySet<string>, id?: string) => {
  if (id === undefined || !set.has(id)) return set;
  const next = new Set(set);
  next.delete(id);
  return next;
};

/**
 * Holds one action at a time behind a 5 s Undo toast. A newer action sends
 * the held one at once; Undo interrupts the hold, so its call never goes out.
 * A held action stops with the page: a reload inside the window sends nothing.
 */
const useHolds = () => {
  const [held, setHeld] = useState<Held>();
  const [failure, setFailure] = useState<UndoFailure>();
  const [hidden, setHidden] = useState(NOTHING_HIDDEN);
  const current = useRef<Held | undefined>(undefined);
  const count = useRef(0);
  const settle = useCallback((id: number) => {
    if (current.current?.id !== id) return;
    current.current = undefined;
    setHeld(undefined);
  }, []);
  const offer = useCallback(
    (next: UndoOffer) => {
      const before = current.current;
      if (before !== undefined)
        Effect.runFork(Deferred.succeed(before.flush, true));
      count.current += 1;
      const id = count.current;
      const flush = Deferred.makeUnsafe<boolean>();
      const fiber = Effect.runFork(
        holdThenCommit(next.commit, flush).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              settle(id);
            }),
          ),
        ),
      );
      const entry: Held = { ...next, fiber, flush, id };
      current.current = entry;
      setHeld(entry);
      setFailure(undefined);
      const { hides } = next;
      if (hides !== undefined) setHidden((set) => new Set(set).add(hides));
    },
    [settle],
  );
  const undo = useCallback(() => {
    const entry = current.current;
    if (entry === undefined) return;
    current.current = undefined;
    setHeld(undefined);
    setHidden((set) => without(set, entry.hides));
    Effect.runFork(Fiber.interrupt(entry.fiber));
    entry.onUndo?.();
  }, []);
  const failed = useCallback((hides: string | undefined, next: UndoFailure) => {
    setHidden((set) => without(set, hides));
    setFailure(next);
  }, []);
  const dismiss = useCallback(() => {
    setFailure(undefined);
  }, []);
  const idle = useCallback(() => current.current === undefined, []);
  const reveal = useCallback((id: string) => {
    setHidden((set) => without(set, id));
  }, []);
  return {
    dismiss,
    failed,
    failure,
    held,
    hidden,
    idle,
    offer,
    reveal,
    undo,
  };
};

/** Gives the frame its Undo toast: the held action and the Sessions it hides. */
export const UndoProvider = ({
  children,
}: {
  readonly children: ReactNode;
}) => {
  const { dismiss, failed, failure, held, hidden, idle, offer, reveal, undo } =
    useHolds();
  const value = useMemo(
    () => ({ failed, hidden, idle, offer, reveal }),
    [failed, hidden, idle, offer, reveal],
  );
  const toast = useMemo(
    () => ({
      dismiss,
      ...(failure === undefined ? {} : { failure }),
      held,
      undo,
    }),
    [dismiss, failure, held, undo],
  );
  return (
    <UndoContext value={value}>
      <ToastContext value={toast}>{children}</ToastContext>
    </UndoContext>
  );
};

/** The frame's Undo; none outside the frame. */
export const useUndo = () => use(UndoContext);

/**
 * Puts a toast in the browser's top layer, above the page and an open
 * drawer, so it never hides behind either. A browser without popovers keeps
 * it as a plain fixed toast.
 */
const showOnTop = (element: HTMLDivElement | null) => {
  if (element === null) return;
  if (typeof element.showPopover === "function") element.showPopover();
  else element.removeAttribute("popover");
};

const TOAST =
  "fixed top-auto right-auto bottom-4 left-1/2 z-50 m-0 flex max-w-[calc(100vw-2rem)] -translate-x-1/2 items-center gap-x-3 rounded-[var(--radius-control)] border border-[oklch(var(--shell-divider))] bg-[oklch(var(--shell-composer-bg))] px-3 py-2 text-[length:var(--shell-fs-row)] text-[oklch(var(--shell-text-primary))] shadow-lg";
const TOAST_BUTTON =
  "shrink-0 rounded-[var(--radius-control)] px-1.5 font-[var(--shell-fw-medium)] underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-[oklch(var(--shell-text-primary))]";

/** A refused action: the row is back, the Node's words show, and the person can try again. */
const FailureToast = ({
  failure,
  onDismiss,
}: {
  readonly failure: UndoFailure;
  readonly onDismiss: () => void;
}) => {
  const handleRetry = () => {
    onDismiss();
    failure.retry?.();
  };
  return (
    <div className={TOAST} popover="manual" ref={showOnTop} role="alert">
      <span className="min-w-0">
        {failure.label}: {failure.text}
      </span>
      {failure.retry === undefined ? null : (
        <button className={TOAST_BUTTON} onClick={handleRetry} type="button">
          Try again
        </button>
      )}
      <button className={TOAST_BUTTON} onClick={onDismiss} type="button">
        Dismiss
      </button>
    </div>
  );
};

/** The held action's toast: what happened and Undo. */
const HeldToast = ({
  held,
  onUndo,
}: {
  readonly held: Held;
  readonly onUndo: () => void;
}) => (
  <div className={TOAST} popover="manual" ref={showOnTop} role="status">
    <span className="min-w-0 truncate">{held.label}</span>
    <button className={TOAST_BUTTON} onClick={onUndo} type="button">
      Undo
    </button>
  </div>
);

/**
 * The toast of the held action, at the foot of the window: what happened
 * and Undo. It shows for the 5 s the action waits; a refusal after the
 * window shows in its place. While a drawer is open the toast renders in
 * it, since a modal drawer takes no press outside itself.
 */
export const UndoToast = () => {
  const toast = use(ToastContext);
  const slot = useToastSlot();
  if (toast === undefined) return null;
  const { dismiss, failure, held, undo } = toast;
  const shown =
    held === undefined ? (
      failure === undefined ? null : (
        <FailureToast failure={failure} onDismiss={dismiss} />
      )
    ) : (
      <HeldToast held={held} onUndo={undo} />
    );
  return shown === null || slot === null ? shown : createPortal(shown, slot);
};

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
