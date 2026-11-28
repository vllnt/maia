"use client";

import { type ReactNode, useMemo, useRef, useState } from "react";

import { Button, cn } from "@vllnt/ui";

import type { ChangedFile } from "../..";
import { DIVIDER, META_TEXT, PAD_X } from "../styles";

import { commentsMessageOf, withComment } from "./comments";
import { REMOVED } from "./file";
import type { Draft, Review, Row, Selection } from "./lines";

/** Sends the comments' message to the Session; `onFailure` gets the Node's words. */
export type SendComments = (
  text: string,
  onFailure: (text: string) => void,
) => void;

/** What the bar says after a send, or why a send did not go. */
type SendNote =
  | { readonly count: number; readonly status: "sent" }
  | { readonly status: "failed"; readonly text: string };

const plural = (count: number, word: string) =>
  `${String(count)} ${word}${count === 1 ? "" : "s"}`;

const NoteLine = ({ note }: { readonly note: SendNote }) => (
  <p
    className={cn(
      META_TEXT,
      "min-w-0 flex-1",
      note.status === "failed" ? REMOVED : undefined,
    )}
    role={note.status === "failed" ? "alert" : "status"}
  >
    {note.status === "failed"
      ? note.text
      : `Sent ${plural(note.count, "comment")} to the Session.`}
  </p>
);

/** The bar over the diff: the comment count and the one Send action, or the last send's outcome. */
const CommentBar = ({
  count,
  note,
  onClear,
  onSend,
}: {
  readonly count: number;
  readonly note?: SendNote;
  readonly onClear: () => void;
  readonly onSend: () => void;
}) =>
  count === 0 && note === undefined ? null : (
    <div
      className={cn(
        DIVIDER,
        PAD_X,
        "flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b py-1.5 font-[family-name:var(--shell-font-sans)]",
      )}
    >
      {note === undefined ? null : <NoteLine note={note} />}
      {count === 0 ? null : (
        <>
          <span
            className={cn(
              META_TEXT,
              "tabular-nums",
              note === undefined ? "flex-1" : undefined,
            )}
          >
            {plural(count, "comment")}
          </span>
          <Button onClick={onClear} size="sm" type="button" variant="ghost">
            Discard
          </Button>
          <Button onClick={onSend} size="sm" type="button">
            Send comments
          </Button>
        </>
      )}
    </div>
  );

const tooLong = (bytes: number): SendNote => ({
  status: "failed",
  text: `These comments make a ${String(Math.ceil(bytes / 1024))} KiB message; a Session takes 16 KiB at most. Remove some or shorten them.`,
});

/** The new draft for picked lines, anchored under the last one; the caller gives its id. */
const draftOf = (
  picked: Selection,
  rows: readonly Row[],
  body: string,
): Omit<Draft, "id"> => {
  const lines = rows.slice(picked.from, picked.to + 1);
  return {
    anchor: lines.at(-1)?.key ?? "",
    body,
    lines: lines.map(({ key: _key, ...line }) => line),
    path: picked.path,
  };
};

/**
 * The pane's comments: picking lines, adding, removing and sending them as
 * one message. A send clears them at once; a refusal brings them back with
 * the Node's words. Without `onSend`, the pane takes no comments.
 */
export const useComments = (
  files: readonly ChangedFile[],
  onSend?: SendComments,
): { readonly bar: ReactNode; readonly review?: Review } => {
  const [drafts, setDrafts] = useState<readonly Draft[]>([]);
  const [selection, setSelection] = useState<Selection>();
  const [note, setNote] = useState<SendNote>();
  const next = useRef(0);
  const order = useMemo(() => files.map(({ path }) => path), [files]);
  if (onSend === undefined) return { bar: null };
  const send = () => {
    const message = commentsMessageOf(drafts);
    if (message.status === "empty") return;
    if (message.status === "too-long") {
      setNote(tooLong(message.bytes));
      return;
    }
    const sent = drafts;
    setDrafts([]);
    setNote({ count: sent.length, status: "sent" });
    onSend(message.text, (text) => {
      setDrafts((current) => [...sent, ...current]);
      setNote({ status: "failed", text });
    });
  };
  const review: Review = {
    drafts,
    onAdd: (picked, rows, body) => {
      next.current += 1;
      const draft = {
        ...draftOf(picked, rows, body),
        id: `comment-${String(next.current)}`,
      };
      setDrafts((current) => withComment(current, draft, order));
      setSelection(undefined);
      setNote(undefined);
    },
    onPick: setSelection,
    onRemove: (id) => {
      setDrafts((current) => current.filter((item) => item.id !== id));
    },
    ...(selection === undefined ? {} : { selection }),
  };
  const bar = (
    <CommentBar
      count={drafts.length}
      {...(note === undefined ? {} : { note })}
      onClear={() => {
        setDrafts([]);
        setSelection(undefined);
      }}
      onSend={send}
    />
  );
  return { bar, review };
};
