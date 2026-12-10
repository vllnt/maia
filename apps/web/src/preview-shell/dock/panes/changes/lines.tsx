"use client";

import { type KeyboardEvent, useEffect, useRef, useState } from "react";

import { Button, cn, Textarea } from "@vllnt/ui";
import { MessageSquare, X } from "lucide-react";

import type { ChangedFile } from "../..";
import {
  FOCUS_RING,
  HOVER,
  META_TEXT,
  MUTED,
  PAD_X,
  PRIMARY,
  ROW_TEXT,
} from "../styles";

import { type DiffComment, lineLabelOf } from "./comments";
import {
  type CodeToken,
  type NumberedLine,
  numberedLinesOf,
  tokensOf,
} from "./diff";

/** Status colour marks what a change added or removed; the code itself stays monochrome. */
const LINE_STYLE = {
  added:
    "bg-[oklch(var(--status-done)/0.12)] text-[oklch(var(--shell-text-primary))]",
  context: "text-[oklch(var(--shell-text-secondary))]",
  removed:
    "bg-[oklch(var(--status-failed)/0.12)] text-[oklch(var(--shell-text-primary))]",
} as const;

const SELECTED_LINE =
  "bg-[oklch(var(--shell-row-hover))] ring-1 ring-inset ring-[oklch(var(--shell-text-muted))]";

/** Syntax by weight and shade alone. */
const TOKEN_STYLE: Readonly<Record<CodeToken["kind"], string>> = {
  comment: "italic text-[oklch(var(--shell-text-muted))]",
  keyword:
    "font-[var(--shell-fw-semibold)] text-[oklch(var(--shell-text-primary))]",
  number: "text-[oklch(var(--shell-text-primary))]",
  plain: "",
  string: "text-[oklch(var(--shell-text-secondary))]",
};

const SIGN = { added: "+", context: " ", removed: "−" } as const;

const GUTTER = "w-10 shrink-0 select-none pr-1 text-right tabular-nums";

/** A file's line as the pane holds it: its numbers and its key (hunk and place). */
export type Row = NumberedLine & { readonly key: string };

export type Hunk = { readonly header: string; readonly rows: readonly Row[] };

/** A range of lines a person picked in one hunk, before they wrote the comment. */
export type Selection = {
  readonly from: number;
  readonly hunk: number;
  readonly path: string;
  readonly to: number;
};

/** A comment as the pane keeps it: what the message carries, and the line it shows under. */
export type Draft = DiffComment & { readonly anchor: string };

/** What the lines need to take comments; absent, the line numbers stay plain text. */
export type Review = {
  readonly drafts: readonly Draft[];
  readonly onAdd: (
    selection: Selection,
    rows: readonly Row[],
    body: string,
  ) => void;
  readonly onPick: (selection?: Selection) => void;
  readonly onRemove: (id: string) => void;
  readonly selection?: Selection;
};

export const hunksOf = (file: ChangedFile): readonly Hunk[] =>
  file.hunks.map((hunk, hunkIndex) => ({
    header: hunk.header,
    rows: numberedLinesOf(hunk).map((line, index) => ({
      ...line,
      key: `${String(hunkIndex)}:${String(index)}`,
    })),
  }));

const Code = ({ text }: { readonly text: string }) => (
  <span>
    {tokensOf(text).map((token, index) => (
      <span className={TOKEN_STYLE[token.kind]} key={index}>
        {token.text}
      </span>
    ))}
  </span>
);

/** The note a person writes for the picked lines: Mod+Enter adds it, Escape drops it. */
const CommentBox = ({
  label,
  onAdd,
  onCancel,
}: {
  readonly label: string;
  readonly onAdd: (body: string) => void;
  readonly onCancel: () => void;
}) => {
  const [body, setBody] = useState("");
  const field = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    field.current?.focus();
  }, []);
  const add = () => {
    if (body.trim() !== "") onAdd(body);
  };
  return (
    <div className="whitespace-normal border-y border-[oklch(var(--shell-divider))] bg-[oklch(var(--shell-canvas))] px-3 py-2 font-[family-name:var(--shell-font-sans)]">
      <p className={cn(META_TEXT, "mb-1.5")}>Comment on {label}</p>
      <Textarea
        aria-label={`Comment on ${label}`}
        className="min-h-16 resize-y text-[length:var(--shell-fs-row)]"
        onChange={(event) => {
          setBody(event.target.value);
        }}
        onKeyDown={(event: KeyboardEvent<HTMLTextAreaElement>) => {
          if (event.key === "Escape") onCancel();
          if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
            event.preventDefault();
            add();
          }
        }}
        placeholder="What should change here?"
        ref={field}
        value={body}
      />
      <div className="mt-1.5 flex justify-end gap-x-1.5">
        <Button onClick={onCancel} size="sm" type="button" variant="ghost">
          Cancel
        </Button>
        <Button
          disabled={body.trim() === ""}
          onClick={add}
          size="sm"
          type="button"
        >
          Comment
        </Button>
      </div>
    </div>
  );
};

const DraftNote = ({
  draft,
  onRemove,
}: {
  readonly draft: Draft;
  readonly onRemove: () => void;
}) => (
  <div className="flex items-start gap-x-2 whitespace-pre-wrap border-y border-[oklch(var(--shell-divider))] bg-[oklch(var(--shell-bubble-bg))] px-3 py-1.5 font-[family-name:var(--shell-font-sans)]">
    <MessageSquare
      aria-hidden="true"
      className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[oklch(var(--shell-text-muted))]"
      strokeWidth={1.5}
    />
    <p className={cn(ROW_TEXT, PRIMARY, "min-w-0 flex-1 break-words")}>
      <span className={cn(META_TEXT, "mr-1.5")}>
        {lineLabelOf(draft.lines)}
      </span>
      {draft.body}
    </p>
    <button
      aria-label={`Remove the comment on ${lineLabelOf(draft.lines)}`}
      className={cn(
        FOCUS_RING,
        HOVER,
        "shrink-0 rounded-[var(--radius-control)] p-0.5",
      )}
      onClick={onRemove}
      type="button"
    >
      <X aria-hidden="true" className="h-3.5 w-3.5" strokeWidth={1.5} />
    </button>
  </div>
);

/** A line's number: a button that picks the line (Shift-click: a range) when the pane takes comments. */
const Gutter = ({
  onPick,
  picked,
  review,
  row,
}: {
  readonly onPick: (range: boolean) => void;
  readonly picked: boolean;
  readonly review?: Review;
  readonly row: Row;
}) =>
  review === undefined ? (
    <span aria-hidden="true" className={cn(MUTED, GUTTER)}>
      {row.new ?? row.old}
    </span>
  ) : (
    <button
      aria-label={`Comment on ${lineLabelOf([row])}; Shift-click or Shift+Enter on another line to pick a range`}
      aria-pressed={picked}
      className={cn(
        MUTED,
        FOCUS_RING,
        GUTTER,
        "hover:text-[oklch(var(--shell-text-primary))] hover:underline",
      )}
      onClick={(event) => {
        onPick(event.shiftKey);
      }}
      onKeyDown={(event) => {
        if (!event.shiftKey || (event.key !== "Enter" && event.key !== " "))
          return;
        event.preventDefault();
        if (!event.repeat) onPick(true);
      }}
      type="button"
    >
      {row.new ?? row.old}
    </button>
  );

/** One diff line: its number, its mark and its code. */
const Line = ({
  onPick,
  picked,
  review,
  row,
}: {
  readonly onPick: (range: boolean) => void;
  readonly picked: boolean;
  readonly review?: Review;
  readonly row: Row;
}) => (
  <div
    className={cn(
      "flex whitespace-pre",
      LINE_STYLE[row.kind],
      picked ? SELECTED_LINE : undefined,
    )}
    data-new-line={row.new}
  >
    <Gutter
      onPick={onPick}
      picked={picked}
      row={row}
      {...(review === undefined ? {} : { review })}
    />
    <span
      aria-hidden="true"
      className={cn(MUTED, "w-5 shrink-0 select-none text-center")}
    >
      {SIGN[row.kind]}
    </span>
    <span className="sr-only">
      {row.kind === "context" ? "" : `${row.kind}: `}
    </span>
    <Code text={row.text} />
  </div>
);

/** The range a click picks: a new line, or with Shift the span from the picked line. */
const pickedRange = (
  at: { readonly hunk: number; readonly index: number; readonly path: string },
  extend: boolean,
  picked?: Selection,
): Selection =>
  extend && picked !== undefined
    ? {
        from: Math.min(picked.from, at.index),
        hunk: at.hunk,
        path: at.path,
        to: Math.max(picked.from, at.index),
      }
    : { from: at.index, hunk: at.hunk, path: at.path, to: at.index };

/** One hunk: its header, then each line with the comments under it and the open comment box. */
export const HunkBlock = ({
  hunk,
  hunkIndex,
  path,
  review,
}: {
  readonly hunk: Hunk;
  readonly hunkIndex: number;
  readonly path: string;
  readonly review?: Review;
}) => {
  const picked =
    review?.selection?.path === path && review.selection.hunk === hunkIndex
      ? review.selection
      : undefined;
  return (
    <div>
      <div
        className={cn(
          PAD_X,
          "bg-[oklch(var(--shell-bubble-bg))] py-0.5 text-[oklch(var(--shell-text-muted))]",
        )}
      >
        {hunk.header}
      </div>
      {hunk.rows.map((row, index) => (
        <div key={row.key}>
          <Line
            onPick={(range) => {
              review?.onPick(
                pickedRange({ hunk: hunkIndex, index, path }, range, picked),
              );
            }}
            picked={
              picked !== undefined && index >= picked.from && index <= picked.to
            }
            row={row}
            {...(review === undefined ? {} : { review })}
          />
          {review?.drafts
            .filter((draft) => draft.path === path && draft.anchor === row.key)
            .map((draft) => (
              <DraftNote
                draft={draft}
                key={draft.id}
                onRemove={() => {
                  review.onRemove(draft.id);
                }}
              />
            ))}
          {review !== undefined && picked?.to === index ? (
            <CommentBox
              label={lineLabelOf(hunk.rows.slice(picked.from, picked.to + 1))}
              onAdd={(body) => {
                review.onAdd(picked, hunk.rows, body);
              }}
              onCancel={() => {
                review.onPick();
              }}
            />
          ) : null}
        </div>
      ))}
    </div>
  );
};
