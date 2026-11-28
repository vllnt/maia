"use client";

import { useMemo } from "react";

import { cn } from "@vllnt/ui";
import { ChevronRight } from "lucide-react";

import type { ChangedFile } from "../..";
import {
  CHANGE_MARK,
  DIVIDER,
  FOCUS_RING,
  HOVER,
  META_TEXT,
  MUTED,
  PAD_X,
  PRIMARY,
  ROW_TEXT,
} from "../styles";

import { FOLD_LINES, lineCountOf, splitPath } from "./diff";
import { HunkBlock, hunksOf, type Review } from "./lines";

export const ADDED = "text-[oklch(var(--status-done))]";
export const REMOVED = "text-[oklch(var(--status-failed))]";

/** The element id of a file's section, for scrolling to it. */
export const fileId = (path: string) =>
  `changes-file-${encodeURIComponent(path)}`;

/** `+7 −3`, or `binary` for a file with no line counts. */
const Counts = ({ file }: { readonly file: ChangedFile }) =>
  file.insertions === undefined ? (
    <span className={MUTED}>binary</span>
  ) : (
    <span className="shrink-0 font-mono text-[11px] tabular-nums">
      <span className={ADDED}>+{file.insertions}</span>{" "}
      <span className={REMOVED}>−{file.deletions ?? 0}</span>
    </span>
  );

/** A file in the list: its mark, name, folder and counts; a click shows it in the diff. */
export const FileLine = ({
  file,
  onPick,
}: {
  readonly file: ChangedFile;
  readonly onPick: (path: string) => void;
}) => {
  const { folder, name } = splitPath(file.path);
  const mark = CHANGE_MARK[file.status];
  return (
    <li>
      <button
        className={cn(
          ROW_TEXT,
          HOVER,
          FOCUS_RING,
          "flex h-[28px] w-full items-center gap-x-2 rounded-[var(--radius-control)] px-2 text-left",
        )}
        onClick={() => {
          onPick(file.path);
        }}
        type="button"
      >
        <span className={cn("w-3 shrink-0 font-mono text-[11px]", mark.tone)}>
          {mark.letter}
          <span className="sr-only"> ({file.status})</span>
        </span>
        <span className={cn(PRIMARY, "shrink-0")}>{name}</span>
        <span className={cn(META_TEXT, "min-w-0 flex-1 truncate")}>
          {folder}
        </span>
        <Counts file={file} />
      </button>
    </li>
  );
};

/** Why a file shows no lines, or fewer than it changed; empty when it shows them all. */
const missingOf = (file: ChangedFile) => {
  if (file.insertions === undefined) return "Binary file: no lines to show.";
  if (file.cut === true)
    return "The Node sends the first 48 KiB of the patch: this file's lines fall past that.";
  return file.hunks.length === 0
    ? "No line changes (a rename or a mode change)."
    : "";
};

/** The sticky header that folds a file. */
const FileHeader = ({
  bodyId,
  file,
  folded,
  onToggle,
}: {
  readonly bodyId: string;
  readonly file: ChangedFile;
  readonly folded: boolean;
  readonly onToggle: () => void;
}) => (
  <h3
    className={cn(
      DIVIDER,
      "sticky top-0 z-[1] border-b bg-[oklch(var(--shell-canvas))]",
    )}
  >
    <button
      aria-controls={bodyId}
      aria-expanded={!folded}
      className={cn(
        FOCUS_RING,
        HOVER,
        PAD_X,
        "flex h-[30px] w-full min-w-0 items-center gap-x-2 text-left",
      )}
      onClick={onToggle}
      type="button"
    >
      <ChevronRight
        aria-hidden="true"
        className={cn(
          "h-3 w-3 shrink-0 text-[oklch(var(--shell-text-muted))] transition-transform",
          folded ? undefined : "rotate-90",
        )}
        strokeWidth={1.75}
      />
      <span
        className={cn(META_TEXT, PRIMARY, "min-w-0 flex-1 truncate font-mono")}
      >
        {file.previousPath === undefined
          ? file.path
          : `${file.previousPath} → ${file.path}`}
      </span>
      <Counts file={file} />
    </button>
  </h3>
);

/** A file's lines: its hunks and why some lines are missing, or the folded line of a large file. */
const FileBody = ({
  file,
  folded,
  onToggle,
  review,
}: {
  readonly file: ChangedFile;
  readonly folded: boolean;
  readonly onToggle: () => void;
  readonly review?: Review;
}) => {
  const hunks = useMemo(() => hunksOf(file), [file]);
  const lines = lineCountOf(file);
  const missing = missingOf(file);
  if (folded)
    return lines > FOLD_LINES ? (
      <button
        className={cn(
          META_TEXT,
          FOCUS_RING,
          HOVER,
          PAD_X,
          "w-full py-1.5 text-left",
        )}
        onClick={onToggle}
        type="button"
      >
        Large file folded: show {lines} lines
      </button>
    ) : null;
  return (
    <>
      {hunks.map((hunk, index) => (
        <HunkBlock
          hunk={hunk}
          hunkIndex={index}
          key={hunk.header + String(index)}
          path={file.path}
          {...(review === undefined ? {} : { review })}
        />
      ))}
      {missing === "" ? null : (
        <p
          className={cn(
            META_TEXT,
            PAD_X,
            "py-1.5 font-[family-name:var(--shell-font-sans)]",
          )}
        >
          {missing}
        </p>
      )}
    </>
  );
};

/**
 * One file of the diff: a header that folds it, then its hunks. The browser
 * skips laying out a file off screen, and a file over the fold limit opens
 * folded, so a large diff stays fast.
 */
export const FileDiff = ({
  file,
  folded,
  onToggle,
  review,
}: {
  readonly file: ChangedFile;
  readonly folded: boolean;
  readonly onToggle: () => void;
  readonly review?: Review;
}) => {
  const bodyId = `${fileId(file.path)}-body`;
  return (
    <section
      aria-label={file.path}
      className="[contain-intrinsic-size:auto_240px] [content-visibility:auto]"
      id={fileId(file.path)}
    >
      <FileHeader
        bodyId={bodyId}
        file={file}
        folded={folded}
        onToggle={onToggle}
      />
      <div id={bodyId}>
        <FileBody
          file={file}
          folded={folded}
          onToggle={onToggle}
          {...(review === undefined ? {} : { review })}
        />
      </div>
    </section>
  );
};
