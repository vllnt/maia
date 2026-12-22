"use client";

import { useEffect, useEffectEvent, useState } from "react";

import { MessageBody } from "../../conversation/message";
import { type MustReadText, useShellSource } from "../../frame";

const META =
  "m-0 text-[length:var(--shell-fs-meta)] leading-[var(--shell-lh-meta)] text-[oklch(var(--shell-text-muted))]";

/** No mentions, Sessions or files to link from a must-read text: its URLs alone. */
const NO_LINKS = {};

/** The text the Node's item holds, once it answered; a new item starts over. */
const useMustRead = (itemId: string): MustReadText | undefined => {
  const read = useShellSource()?.inbox?.read;
  const [held, setHeld] = useState<{
    readonly itemId: string;
    readonly text: MustReadText;
  }>();
  const ask = useEffectEvent((onText: (text: MustReadText) => void) => {
    if (read === undefined)
      onText({ status: "failed", text: "This page reads no Inbox text." });
    else read(itemId, onText);
  });
  useEffect(() => {
    let current = true;
    ask((text) => {
      if (current) setHeld({ itemId, text });
    });
    return () => {
      current = false;
    };
  }, [itemId]);
  return held?.itemId === itemId ? held.text : undefined;
};

/**
 * A must-read item's text (MUSTREAD-1), as Markdown the conversation shows:
 * HTML outside a fence stays text, links open in a new tab, and a fenced
 * page runs once the person opens it, never before.
 */
export const MustRead = ({ itemId }: { readonly itemId: string }) => {
  const text = useMustRead(itemId);
  if (text === undefined) return <p className={META}>Reading…</p>;
  if (text.status === "failed") return <p className={META}>{text.text}</p>;
  return (
    <section
      aria-label="The text to read"
      className="max-h-[60vh] overflow-y-auto rounded-[var(--radius-control)] border border-[oklch(var(--shell-divider))] p-3"
    >
      <MessageBody context={NO_LINKS} text={text.markdown} />
    </section>
  );
};
