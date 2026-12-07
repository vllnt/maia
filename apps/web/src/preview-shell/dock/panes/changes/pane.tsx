"use client";

import { type RefObject, useEffect, useRef, useState } from "react";

import { cn } from "@vllnt/ui";
import { ArrowLeft } from "lucide-react";

import type { ChangedFile, DockId } from "../..";
import {
  DIVIDER,
  META_TEXT,
  MONO,
  PAD_X,
  splitEdgeOf,
  splitOf,
} from "../styles";

import { diffTotalsOf, FOLD_LINES, lineCountOf } from "./diff";
import { type SendComments, useComments } from "./drafts";
import {
  ADDED,
  FileDiff,
  fileId,
  FileLine,
  type OpenFile,
  REMOVED,
} from "./file";

/** A file a surface asks the pane to show, at a new-file line when given; a new `seq` shows it again. */
export type ChangesReveal = {
  readonly line?: number;
  readonly path: string;
  readonly seq: number;
};

/** Which files a person folded or unfolded, against the default (a large file opens folded). */
const foldedAtFirst = (file: ChangedFile) => lineCountOf(file) > FOLD_LINES;

const useFolds = () => {
  const [flipped, setFlipped] = useState<ReadonlySet<string>>(() => new Set());
  const isFolded = (file: ChangedFile) =>
    flipped.has(file.path) ? !foldedAtFirst(file) : foldedAtFirst(file);
  const setOpen = (file: ChangedFile, open: boolean) => {
    setFlipped((current) => {
      const next = new Set(current);
      if (open === foldedAtFirst(file)) next.add(file.path);
      else next.delete(file.path);
      return next;
    });
  };
  return { isFolded, setOpen };
};

const scrollTo = (
  scroller: RefObject<HTMLDivElement | null>,
  path: string,
  line?: number,
) => {
  const section = scroller.current?.querySelector(
    `#${CSS.escape(fileId(path))}`,
  );
  const row =
    line === undefined
      ? undefined
      : section?.querySelector(`[data-new-line="${String(line)}"]`);
  (row ?? section)?.scrollIntoView({
    block: row === undefined ? "start" : "center",
  });
};

/**
 * Shows the file `reveal` names once per `seq`: it unfolds the file as it
 * renders, then scrolls to it after the browser draws it. A re-read of the
 * files never scrolls again.
 */
const useReveal = (
  files: readonly ChangedFile[],
  setOpen: (file: ChangedFile, open: boolean) => void,
  reveal?: ChangesReveal,
) => {
  const scroller = useRef<HTMLDivElement>(null);
  const [shown, setShown] = useState<number>();
  const file =
    reveal === undefined
      ? undefined
      : files.find(({ path }) => path === reveal.path);
  if (reveal !== undefined && file !== undefined && reveal.seq !== shown) {
    setShown(reveal.seq);
    setOpen(file, true);
  }
  const scrolled = useRef<number>(undefined);
  useEffect(() => {
    if (reveal === undefined || shown !== reveal.seq) return;
    if (scrolled.current === reveal.seq) return;
    const frame = requestAnimationFrame(() => {
      scrolled.current = reveal.seq;
      scrollTo(scroller, reveal.path, reveal.line);
    });
    return () => {
      cancelAnimationFrame(frame);
    };
  }, [reveal, shown]);
  return scroller;
};

/** The branch against its base, over the file list. */
const BranchLine = ({
  base,
  branch,
}: {
  readonly base?: string;
  readonly branch: string;
}) => (
  <p
    className={cn(
      META_TEXT,
      PAD_X,
      "flex min-w-0 items-center gap-x-1 pt-1.5 font-mono",
    )}
  >
    <span className="truncate">{branch}</span>
    {base === undefined ? null : (
      <>
        <ArrowLeft
          aria-label="from"
          className="h-3 w-3 shrink-0"
          strokeWidth={1.5}
        />
        <span className="truncate">{base}</span>
      </>
    )}
  </p>
);

/** The changed files with their counts; a click shows the file in the diff. */
const FileList = ({
  base,
  branch,
  dock,
  files,
  onPick,
  unlisted,
}: {
  readonly base?: string;
  readonly branch?: string;
  readonly dock: DockId;
  readonly files: readonly ChangedFile[];
  readonly onPick: (path: string) => void;
  readonly unlisted?: number;
}) => {
  const totals = diffTotalsOf(files);
  return (
    <nav
      aria-label="Changed files"
      className={cn(
        DIVIDER,
        splitEdgeOf(dock),
        "flex max-h-[40%] min-h-0 shrink-0 flex-col md:max-h-none",
        dock === "bottom" ? "md:w-[320px]" : "md:max-h-[40%]",
      )}
    >
      {branch === undefined ? null : (
        <BranchLine branch={branch} {...(base === undefined ? {} : { base })} />
      )}
      <p
        className={cn(
          META_TEXT,
          PAD_X,
          "flex shrink-0 items-center gap-x-2 py-1.5 tabular-nums",
        )}
      >
        {files.length} {files.length === 1 ? "file" : "files"}
        <span className={ADDED}>+{totals.insertions}</span>
        <span className={REMOVED}>−{totals.deletions}</span>
      </p>
      <ul className="min-h-0 flex-1 overflow-auto px-1.5 pb-2">
        {files.map((file) => (
          <FileLine file={file} key={file.path} onPick={onPick} />
        ))}
        {unlisted === undefined ? null : (
          <li className={cn(META_TEXT, "px-2 py-1.5")}>
            {unlisted} more changed {unlisted === 1 ? "file" : "files"}: the
            Node lists the first 256.
          </li>
        )}
      </ul>
    </nav>
  );
};

/**
 * The Session's changed files with their counts beside the diff of every
 * file, each folding on its header. Given `onSend`, a click on a line number
 * (Shift-click for a range) opens a comment, and "Send comments" sends them
 * all to the Session as one message.
 */
export const ChangesPane = ({
  dock,
  files,
  onOpen,
  onSend,
  reveal,
  ...list
}: {
  /** The base of the branch, shown over the list. */
  readonly base?: string;
  readonly branch?: string;
  readonly dock: DockId;
  readonly files: readonly ChangedFile[];
  /** Opens a file in an editor; absent shows no open button. */
  readonly onOpen?: OpenFile;
  /** Absent turns comments off. */
  readonly onSend?: SendComments;
  readonly reveal?: ChangesReveal;
  /** Changed files the Node did not list (it lists 256). */
  readonly unlisted?: number;
}) => {
  const { isFolded, setOpen } = useFolds();
  const comments = useComments(files, onSend);
  const scroller = useReveal(files, setOpen, reveal);
  if (files.length === 0)
    return (
      <p className={cn(META_TEXT, PAD_X, "py-3")}>
        No changes in this Session yet.
      </p>
    );
  const show = (path: string) => {
    const file = files.find((item) => item.path === path);
    if (file !== undefined) setOpen(file, true);
    scrollTo(scroller, path);
  };
  return (
    <div className={cn("flex h-full min-h-0", splitOf(dock))}>
      <FileList {...list} dock={dock} files={files} onPick={show} />
      <section
        aria-label="Diff"
        className="flex min-h-0 min-w-0 flex-1 flex-col"
      >
        {comments.bar}
        <div
          className={cn(MONO, "min-h-0 flex-1 overflow-auto pb-2")}
          ref={scroller}
        >
          {files.map((file) => (
            <FileDiff
              file={file}
              folded={isFolded(file)}
              key={file.path}
              {...(onOpen === undefined ? {} : { onOpen })}
              onToggle={() => {
                setOpen(file, isFolded(file));
              }}
              {...(comments.review === undefined
                ? {}
                : { review: comments.review })}
            />
          ))}
        </div>
      </section>
    </div>
  );
};
