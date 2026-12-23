"use client";

import { type KeyboardEvent, useEffect, useRef, useState } from "react";

import { nodeOnlyOf, type SessionRow as SessionRowData } from "../../..";
import {
  useArchiveSession,
  useInboxActions,
  useSessionEdits,
} from "../../../attention";
import { useFrameData, useShellNow } from "../../../frame";
import { requestLineOf, useOpenRequest } from "../../../requests";
import {
  snoozeChoicesOf,
  useCustomSnooze,
  useSessionSnooze,
} from "../../../snooze";
import type { RowAction } from "../../running-jobs";
import { InlineAnswer } from "../../running-jobs";
import { questionOf, rowActionOf } from "../../running-jobs";

import { RenameField, RowBody, type SessionRowItemProps } from "./row";

/** An archived row's one action: Restore (`session.unarchive`). */
const restoreOf = (
  session: SessionRowData,
  edits: ReturnType<typeof useSessionEdits>,
): readonly RowAction[] =>
  edits === undefined
    ? []
    : [
        {
          id: "restore",
          key: "U",
          label: "Restore",
          run: () => {
            edits.restore(session);
          },
        },
      ];

/**
 * The row's Snooze: 1 hour, Tonight, Tomorrow or a custom time in its
 * submenu, Tomorrow on its key; Unsnooze while the person snoozed it.
 */
const useSnoozeAction = (
  session: SessionRowData,
  onCustom: () => void,
): readonly RowAction[] => {
  const snooze = useSessionSnooze();
  const now = useShellNow();
  if (snooze === undefined) return [];
  if (session.snoozedUntil !== undefined)
    return [
      {
        id: "snooze",
        key: "H",
        label: "Unsnooze",
        on: true,
        run: () => {
          snooze.wake(session);
        },
      },
    ];
  const choices = snoozeChoicesOf(now).map(({ label, until }) => ({
    label,
    run: () => {
      snooze.snooze(session, until);
    },
  }));
  return [
    {
      choices: [...choices, { label: "Custom time…", run: onCustom }],
      id: "snooze",
      key: "H",
      label: "Snooze",
      run: choices.at(-1)?.run ?? onCustom,
    },
  ];
};

/**
 * What a person can do to the row, in menu order: Rename, Pin or Unpin,
 * Done where the Node holds an Inbox item for the Session, Snooze or
 * Unsnooze, and Archive (with Undo). An archived Session offers Restore.
 */
const useRowActions = (
  session: SessionRowData,
  onRename: () => void,
  onCustomSnooze: () => void,
): readonly RowAction[] => {
  const archive = useArchiveSession();
  const edits = useSessionEdits();
  const inbox = useInboxActions();
  const snooze = useSnoozeAction(session, onCustomSnooze);
  const data = useFrameData();
  if (session.archived === true) return restoreOf(session, edits);
  const item =
    data === undefined
      ? undefined
      : nodeOnlyOf(data).find(({ sessionId }) => sessionId === session.id);
  const held =
    item === undefined
      ? undefined
      : { id: item.id, revision: item.revision, title: session.title };
  const pinned = session.pinned === true;
  return [
    ...(edits === undefined
      ? []
      : [
          { id: "rename", key: "R", label: "Rename", run: onRename } as const,
          {
            id: "pin",
            key: "P",
            label: pinned ? "Unpin" : "Pin",
            ...(pinned ? { on: true as const } : {}),
            run: () => {
              edits.pin(session, !pinned);
            },
          } as const,
        ]),
    ...(inbox === undefined || held === undefined
      ? []
      : [
          {
            id: "done",
            key: "D",
            label: "Done",
            run: () => {
              inbox.settle(held);
            },
          } as const,
        ]),
    ...snooze,
    ...(archive === undefined
      ? []
      : [
          {
            id: "archive",
            key: "E",
            label: "Archive",
            run: () => {
              archive(session);
            },
          } as const,
        ]),
  ];
};

/** Whether a key press starts on the row itself, not on its menu, its card or its name field. */
const onRow = (event: KeyboardEvent<HTMLElement>): boolean =>
  event.target instanceof HTMLElement &&
  event.target.dataset.sessionRow !== undefined;

/** Space on the row itself (not on its menu or the card) peeks at what the Session waits on. */
const peeksOn = (event: KeyboardEvent<HTMLElement>): boolean =>
  event.key === " " && onRow(event);

/** Gives focus back to the row after the name field closes. */
const focusRow = (sessionId: string) => {
  document
    .querySelector<HTMLElement>(
      `[data-session-id="${CSS.escape(sessionId)}"] [data-session-row]`,
    )
    ?.focus();
};

/**
 * The row's Rename: the open field, and the new title until the Node's next
 * read carries it (or puts the old one back on a refusal). Leaving the
 * field gives focus back to the row.
 */
const useRename = (session: SessionRowData) => {
  const edits = useSessionEdits();
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState<string>();
  const refocus = useRef(false);
  if (pending !== undefined && pending === session.title) setPending(undefined);
  useEffect(() => {
    if (open || !refocus.current) return;
    refocus.current = false;
    focusRow(session.id);
  }, [open, session.id]);
  return {
    done: (title?: string) => {
      setOpen(false);
      refocus.current = true;
      if (title === undefined || edits === undefined) return;
      setPending(title);
      edits.rename(session, title, () => {
        setPending(undefined);
      });
    },
    open,
    start: () => {
      setOpen(true);
    },
    title: pending ?? session.title,
  };
};

/**
 * The row's peek at what its Session waits on: the question the data
 * carries or the request the book read (its text and choices), and the card
 * that opens under the row on Answer or on Space.
 */
const usePeek = (session: SessionRowData, compact: boolean) => {
  const [open, setOpen] = useState(false);
  const [byKey, setByKey] = useState(false);
  const request = useOpenRequest(compact ? undefined : session.waitsFor);
  const question = compact
    ? undefined
    : (questionOf(session) ??
      (request === undefined ? undefined : requestLineOf(request)));
  const answerable =
    !compact && (question !== undefined || session.waitsFor !== undefined);
  return {
    answerable,
    byKey,
    close: () => {
      setOpen(false);
    },
    handleKeyDown: (event: KeyboardEvent<HTMLElement>) => {
      if (!answerable || !peeksOn(event)) return;
      event.preventDefault();
      setByKey(true);
      setOpen(!open);
    },
    handleToggle: () => {
      setByKey(false);
      setOpen(!open);
    },
    open,
    question,
  };
};

/**
 * One Session of the panel: status dot, executor logo, the title over one
 * line, the status in words with the machine, and the age. The row (a link
 * when the frame gives the Session's address) opens the Session. A "…" button
 * on hover or focus, right-click and the menu key open the row menu. A
 * needs-you row that carries its question shows it, with an Answer action
 * beside the row that opens the shared answer card in place. A compact row
 * keeps the dot, the logo, the title and the age.
 */
export const SessionRowItem = ({
  compact,
  href,
  onAnswer,
  onFocus,
  onSelect,
  selected,
  session,
  tabStop,
}: SessionRowItemProps) => {
  const rename = useRename(session);
  const customSnooze = useCustomSnooze(session);
  const actions = useRowActions(session, rename.start, customSnooze.open);
  const peek = usePeek(session, compact);
  const shown = peek.open ? undefined : peek.question;
  const handleKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    peek.handleKeyDown(event);
    if (event.defaultPrevented || !onRow(event)) return;
    const id = rowActionOf(event);
    const action = actions.find((each) => each.id === id);
    if (action === undefined) return;
    event.preventDefault();
    action.run();
  };
  const titled = { ...session, title: rename.title };
  const handleRenameDone = rename.done;
  return (
    <div
      data-session-id={session.id}
      onKeyDown={handleKeyDown}
      role="presentation"
    >
      <div className="group/row relative [container-type:inline-size]">
        {rename.open ? (
          <RenameField
            compact={compact}
            onDone={handleRenameDone}
            session={titled}
          />
        ) : (
          <RowBody
            actions={actions}
            compact={compact}
            onFocus={onFocus}
            onSelect={onSelect}
            selected={selected}
            session={titled}
            tabStop={tabStop}
            {...(href === undefined ? {} : { href })}
            {...(shown === undefined ? {} : { question: shown })}
          />
        )}
      </div>
      {peek.answerable ? (
        <InlineAnswer
          focusOnOpen={peek.byKey}
          onAnswer={(answer) => {
            onAnswer(session.id, answer);
            peek.close();
          }}
          onToggle={peek.handleToggle}
          open={peek.open}
          session={session}
          {...(peek.question === undefined ? {} : { question: peek.question })}
        />
      ) : null}
      {customSnooze.dialog}
    </div>
  );
};
