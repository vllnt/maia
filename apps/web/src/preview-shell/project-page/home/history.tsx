"use client";

import { useState } from "react";

import { cn } from "@vllnt/ui";

import { META_TEXT, MUTED, PAD_X, ROW_TEXT } from "../../dock";
import { ActionButton } from "../../settings";
import { Author } from "../model";
import { agoOf, type PageHistoryEntry, type PageView } from "../model";
import { usePageReader } from "../model";

type RowProps = {
  /** The page's current revision: Restore offers every revision but this one. */
  readonly current: string;
  readonly now?: number;
  readonly onRestore?: (toRevision: string) => void;
};

const Revision = ({
  current,
  entry,
  now,
  onRestore,
}: RowProps & { readonly entry: PageHistoryEntry }) => (
  <li
    className={cn(PAD_X, ROW_TEXT, "flex items-start gap-x-2 py-1")}
    data-revision={entry.revision}
  >
    <div className="min-w-0 flex-1">
      <span className="tabular-nums">Revision {entry.revision}</span>
      <span className={MUTED}>
        {" "}
        · <Author actor={entry.actor} />
        {now === undefined ? "" : ` · ${agoOf(entry.at, now)}`}
      </span>
      <p className={cn(META_TEXT, MUTED, "break-words")}>{entry.diffSummary}</p>
    </div>
    {onRestore === undefined || entry.revision === current ? null : (
      <ActionButton
        label={`Restore revision ${entry.revision}`}
        onClick={() => {
          onRestore(entry.revision);
        }}
      >
        Restore
      </ActionButton>
    )}
  </li>
);

const More = ({ onMore }: { readonly onMore: () => void }) => (
  <li className={cn(PAD_X, "py-2")}>
    <ActionButton onClick={onMore}>Older revisions</ActionButton>
  </li>
);

/** One older chunk of revisions, read when the person asked for it; the last offers the next. */
const OlderChunk = ({
  before,
  onMore,
  pageId,
  projectId,
  ...row
}: RowProps & {
  readonly before: string;
  /** Given on the last chunk: asks for the chunk after it. */
  readonly onMore?: (before: string) => void;
  readonly pageId: string;
  readonly projectId: string;
}) => {
  const read = usePageReader().useHistory(projectId, pageId, before);
  if (read.status === "loading")
    return <li className={cn(PAD_X, META_TEXT, MUTED, "py-1")}>Reading…</li>;
  if (read.status === "failed") {
    const { retry, text } = read;
    return (
      <li className={cn(PAD_X, META_TEXT, "space-y-1 py-1")}>
        <p role="status">{text}</p>
        {retry === undefined ? null : (
          <ActionButton onClick={retry}>Try again</ActionButton>
        )}
      </li>
    );
  }
  const { entries, olderBefore } = read.chunk;
  return (
    <>
      {entries.map((entry) => (
        <Revision entry={entry} key={entry.revision} {...row} />
      ))}
      {onMore === undefined || olderBefore === undefined ? null : (
        <More
          onMore={() => {
            onMore(olderBefore);
          }}
        />
      )}
    </>
  );
};

/**
 * A page's History drawer: its revisions newest first, who made each, when
 * and what changed, 20 at a time with "Older revisions" for the next 20.
 * With `onRestore`, each revision but the current one offers Restore, which
 * makes a new revision equal to it.
 */
export const HistoryDrawer = ({
  id,
  now,
  onRestore,
  view,
}: {
  readonly id: string;
  readonly now?: number;
  readonly onRestore?: (toRevision: string) => void;
  readonly view: PageView;
}) => {
  const { history, olderBefore, page } = view;
  const [older, setOlder] = useState<readonly string[]>([]);
  const row: RowProps = {
    current: page.revision,
    ...(now === undefined ? {} : { now }),
    ...(onRestore === undefined ? {} : { onRestore }),
  };
  const more = (before: string) => {
    setOlder([...older, before]);
  };
  return (
    <section
      aria-label="History"
      className="border-y border-[oklch(var(--shell-divider))] py-1"
      id={id}
    >
      <ol aria-label="Revisions, newest first">
        {history.map((entry) => (
          <Revision entry={entry} key={entry.revision} {...row} />
        ))}
        {older.length === 0 && olderBefore !== undefined ? (
          <More
            onMore={() => {
              more(olderBefore);
            }}
          />
        ) : null}
        {older.map((before, index) => (
          <OlderChunk
            before={before}
            key={before}
            pageId={page.id}
            projectId={page.projectId}
            {...row}
            {...(index === older.length - 1 ? { onMore: more } : {})}
          />
        ))}
      </ol>
    </section>
  );
};
