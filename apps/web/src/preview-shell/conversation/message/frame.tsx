"use client";

import { type ReactNode, useState } from "react";

import type { ConversationMessage } from "../..";

import { anchorOf } from "./anchor";
import { MessageBar } from "./bar";

export type MessageFrameProps = {
  readonly children: ReactNode;
  readonly index: number;
  /** Who wrote it, for the screen reader: "You", a person's name, an Agent's name. */
  readonly label: string;
  readonly messages: readonly ConversationMessage[];
  readonly onFork?: () => void;
  readonly side: "end" | "start";
};

/** Whether the browser's context menu came from a long press on a touch screen. */
const isLongPress = (event: Event) =>
  "pointerType" in event && event.pointerType === "touch";

/**
 * One message with its actions below it: an article a permalink opens and
 * focuses (`#m-<id>`). Tab reaches the actions; from them, the up and down
 * arrows move to the message above or below. A long press on touch opens
 * the actions menu in place of the browser's.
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
  const id = messages[index]?.id ?? String(index);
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
      tabIndex={-1}
    >
      {children}
      <MessageBar
        index={index}
        messages={messages}
        onOpenChange={setOpen}
        open={open}
        side={side}
        {...(onFork === undefined ? {} : { onFork })}
      />
    </article>
  );
};
