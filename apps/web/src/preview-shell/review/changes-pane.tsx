"use client";

import { cn } from "@vllnt/ui";

import {
  ChangesPane,
  type ChangesReveal,
  type DockId,
  META_TEXT,
  PAD_X,
} from "../dock";
import { useOpenInEditor } from "../editor";

import { useSessionReview } from "./book";

const Note = ({ children }: { readonly children: string }) => (
  <p className={cn(META_TEXT, PAD_X, "py-3")}>{children}</p>
);

const SKELETON_WIDTHS = ["80%", "62%", "44%"] as const;

/** The pane's skeleton while the first read runs. */
export const PaneLoading = ({ label }: { readonly label: string }) => (
  <div
    aria-busy="true"
    aria-label={label}
    className={cn(PAD_X, "space-y-2 py-3")}
  >
    {SKELETON_WIDTHS.map((width) => (
      <div
        className="h-3.5 animate-pulse rounded bg-[oklch(var(--shell-bubble-bg))]"
        key={width}
        style={{ width }}
      />
    ))}
  </div>
);

/**
 * The Changes pane on the Node: the Session's worktree against its base
 * (`session.diff`), read again while it shows, with inline comments sent to
 * the Session as one message (`turn.send`). `reveal` (a chat's file link)
 * opens one file.
 */
export const LiveChangesPane = ({
  dock,
  reveal,
  sessionId,
}: {
  readonly dock: DockId;
  readonly reveal?: ChangesReveal;
  readonly sessionId?: string;
}) => {
  const { book, review } = useSessionReview(sessionId);
  const editor = useOpenInEditor(sessionId);
  if (sessionId === undefined)
    return <Note>Open a Session to see what it changed.</Note>;
  const read = review?.changes;
  if (book === undefined || read === undefined || read.status === "loading")
    return <PaneLoading label="Reading the changes" />;
  if (read.status === "none")
    return (
      <Note>
        This Session works without a worktree of its own, so it has no changes
        to show.
      </Note>
    );
  if (read.status === "failed") return <Note>{read.text}</Note>;
  const { base, branch, files, unlisted } = read.value;
  return (
    <>
      {editor?.failure === undefined ? null : <Note>{editor.failure}</Note>}
      <ChangesPane
        {...(base === undefined ? {} : { base })}
        branch={branch}
        dock={dock}
        files={files}
        {...(editor === undefined
          ? {}
          : {
              onOpen: (path: string, line?: number) => {
                editor.open({ path, ...(line === undefined ? {} : { line }) });
              },
            })}
        onSend={(text, onFailure) => {
          book.send(sessionId, text, onFailure);
        }}
        {...(reveal === undefined ? {} : { reveal })}
        {...(unlisted === undefined ? {} : { unlisted })}
      />
    </>
  );
};
