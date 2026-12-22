"use client";

import {
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from "react";

import { Button, Textarea } from "@vllnt/ui";

import type { ConversationMessage, ForkPoint } from "../../..";
import { anchorOf } from "../clipboard";
import { focusMessageBar } from "../clipboard";

import { MessageBar } from "./bar";

export type MessageFrameProps = {
  readonly children: ReactNode;
  readonly index: number;
  /** Who wrote it, for the screen reader: "You", a person's name, an Agent's name. */
  readonly label: string;
  readonly messages: readonly ConversationMessage[];
  /** Starts a new Session at a turn: Fork, Retry, and Edit once the person sends the new text. */
  readonly onFork?: (point: ForkPoint) => void;
  readonly side: "end" | "start";
};

/** Whether the browser's context menu came from a long press on a touch screen. */
const isLongPress = (event: Event) =>
  "pointerType" in event && event.pointerType === "touch";

type EditPromptProps = {
  readonly onCancel: () => void;
  /** Sends the edited text; the fork's preview asks for the person's confirmation next. */
  readonly onSend: (text: string) => void;
  readonly text: string;
};

/**
 * A person's message opened for editing in place: its text in a field,
 * Cancel, and "Send in a new Session", which starts a fork before the
 * message's turn with the edited text as its prompt. Escape cancels;
 * Cmd or Ctrl+Enter sends.
 */
const EditPrompt = ({ onCancel, onSend, text }: EditPromptProps) => {
  const [draft, setDraft] = useState(text);
  const field = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    field.current?.focus();
  }, []);
  const empty = draft.trim() === "";
  const send = () => {
    if (!empty) onSend(draft);
  };
  return (
    <div className="w-full max-w-full">
      <Textarea
        aria-label="Edit message"
        className="min-h-20 w-full resize-y text-[length:var(--shell-fs-row)]"
        onChange={(event) => {
          setDraft(event.target.value);
        }}
        onKeyDown={(event: KeyboardEvent<HTMLTextAreaElement>) => {
          if (event.nativeEvent.isComposing || event.key === "Process") return;
          if (event.key === "Escape") {
            event.preventDefault();
            onCancel();
          }
          if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
            event.preventDefault();
            send();
          }
        }}
        ref={field}
        value={draft}
      />
      <div className="mt-1.5 flex flex-wrap justify-end gap-1.5">
        <Button onClick={onCancel} size="sm" type="button" variant="ghost">
          Cancel
        </Button>
        <Button disabled={empty} onClick={send} size="sm" type="button">
          Send in a new Session
        </Button>
      </div>
    </div>
  );
};

/** The message's text, for the editor to start from. */
const textOf = (message: ConversationMessage | undefined) =>
  message?.kind === "person" ? message.text : "";

/** A phone tap toggles the row; Tab reaches More through the toolbar's focus styles. */
const useTapActions = () => {
  const article = useRef<HTMLElement>(null);
  const [revealed, setRevealed] = useState(false);
  useEffect(() => {
    const element = article.current;
    if (!element) return;
    const listeners = new AbortController();
    const { signal } = listeners;
    element.addEventListener(
      "click",
      (event) => {
        if (
          event.detail > 0 &&
          window.matchMedia("(width < 768px)").matches &&
          event.target instanceof Element &&
          !event.target.closest(
            'a, button, summary, input, textarea, pre, [role="button"], [data-message-bar]',
          )
        )
          setRevealed((shown) => !shown);
      },
      { signal },
    );
    if (revealed) {
      document.addEventListener(
        "pointerdown",
        (event) => {
          if (event.target instanceof Node && !element.contains(event.target))
            setRevealed(false);
        },
        { capture: true, signal },
      );
      document.addEventListener(
        "keydown",
        (event) => {
          if (event.key === "Escape") setRevealed(false);
        },
        { capture: true, signal },
      );
    }
    return () => {
      listeners.abort();
    };
  }, [revealed]);
  return { article, revealed };
};

/**
 * One message with its actions below it: an article a permalink opens and
 * focuses (`#m-<id>`). Tab reaches the actions; from them, the up and down
 * arrows move to the message above or below. A long press on touch opens
 * the actions menu in place of the browser's; on a phone a tap on the
 * message toggles its actions. Edit shows the person's text
 * in a field in place of the message until the person sends or cancels it.
 */
export const MessageFrame = ({
  children,
  index,
  label,
  messages,
  onFork,
  side,
}: MessageFrameProps) => {
  const [open, setOpen] = useState(false);
  const { article, revealed } = useTapActions();
  const [editing, setEditing] = useState<ForkPoint>();
  const message = messages[index];
  const id = message?.id ?? String(index);
  return (
    <article
      aria-label={label}
      className="group/message scroll-mt-16 rounded-[var(--radius-control)] outline-none focus-visible:ring-2 focus-visible:ring-[oklch(var(--status-unread))] focus-visible:ring-offset-4 focus-visible:ring-offset-[oklch(var(--shell-canvas))] target:ring-1 target:ring-[oklch(var(--shell-text-muted))] target:ring-offset-4 target:ring-offset-[oklch(var(--shell-canvas))]"
      id={anchorOf(id)}
      onContextMenu={(event) => {
        if (!isLongPress(event.nativeEvent)) return;
        event.preventDefault();
        setOpen(true);
      }}
      ref={article}
      tabIndex={-1}
    >
      {editing === undefined || onFork === undefined ? (
        children
      ) : (
        <EditPrompt
          onCancel={() => {
            setEditing(undefined);
            focusMessageBar(article.current);
          }}
          onSend={(text) => {
            setEditing(undefined);
            onFork({ ...editing, rerun: { text } });
          }}
          text={textOf(message)}
        />
      )}
      <MessageBar
        index={index}
        messages={messages}
        onEdit={setEditing}
        onOpenChange={setOpen}
        open={open}
        revealed={revealed}
        side={side}
        {...(onFork === undefined ? {} : { onFork })}
      />
    </article>
  );
};
