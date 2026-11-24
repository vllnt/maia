import { cn, statusDotVariants } from "@vllnt/ui";
import Link from "next/link";

import { sessionHref } from "../navigation";
import { FOCUS, ROW } from "../rows";
import {
  groupThreads,
  IDLE_REASON,
  reasonOf,
  relativeAge,
  type SessionEntry,
  THREAD_BUCKETS,
  type ThreadBucket,
  titleOf,
} from "../session-state";

/** The name of each section of Threads. */
const SECTION_TITLES: Readonly<Record<ThreadBucket, string>> = {
  done: "Done",
  idle: "Idle",
  needsYou: "Needs you",
  working: "Working",
};

/** The marker at the start of a row: a dot for what waits or ended, a ring for what runs or rests. */
const Marker = ({ bucket }: { readonly bucket: ThreadBucket }) => {
  if (bucket === "working")
    return (
      <span
        aria-hidden="true"
        className="size-2.5 shrink-0 rounded-full border-2 border-foreground border-t-transparent motion-safe:animate-spin"
        data-marker="working"
      />
    );
  if (bucket === "idle")
    return (
      <span
        aria-hidden="true"
        className="size-2.5 shrink-0 rounded-full border border-muted-foreground"
        data-marker="idle"
      />
    );
  return (
    <span
      aria-hidden="true"
      className={statusDotVariants({
        tone: bucket === "done" ? "success" : "warning",
      })}
      data-marker={bucket}
    />
  );
};

/** The harness the Session runs on, as one letter in a small square; none when the record names none. */
const HarnessMark = ({ entry }: { readonly entry: SessionEntry }) => {
  const kind = entry.session.executor?.kind;
  if (kind === undefined) return null;
  return (
    <span
      aria-hidden="true"
      className="flex size-4 shrink-0 items-center justify-center rounded-sm border border-border text-[10px] uppercase"
      data-harness={kind}
      title={kind}
    >
      {kind.slice(0, 1)}
    </span>
  );
};

/** The second line of a row: why it waits, or that the Session waits for a message. A working or done row says nothing more. */
const lineOf = (bucket: ThreadBucket, entry: SessionEntry) => {
  if (bucket === "needsYou") return reasonOf(entry);
  return bucket === "idle" ? IDLE_REASON : undefined;
};

const Thread = ({
  bucket,
  entry,
  focusedId,
  now,
  onPick,
  projectId,
}: {
  readonly bucket: ThreadBucket;
  readonly entry: SessionEntry;
  readonly focusedId?: string;
  readonly now: number;
  readonly onPick: () => void;
  readonly projectId: string;
}) => {
  const { session } = entry;
  const line = lineOf(bucket, entry);
  return (
    <li>
      <Link
        aria-current={session.id === focusedId ? "page" : undefined}
        className={cn(
          ROW,
          FOCUS,
          "flex-col items-stretch gap-0 px-2 py-1",
          session.id === focusedId && "bg-accent text-foreground",
        )}
        href={sessionHref(projectId, session.id)}
        onClick={onPick}
        title={titleOf(entry)}
      >
        <span className="flex items-center gap-2">
          <Marker bucket={bucket} />
          {bucket === "needsYou" ? <HarnessMark entry={entry} /> : null}
          <span className="min-w-0 flex-1 truncate text-foreground">
            {titleOf(entry)}
          </span>
          <span className="shrink-0 text-[11px] tabular-nums">
            {relativeAge(session.updatedAt, now)}
          </span>
        </span>
        {line === undefined ? null : (
          <span className="truncate pl-4 text-[11px]">{line}</span>
        )}
      </Link>
    </li>
  );
};

/**
 * Threads: the project's Sessions other than its major one, in four sections
 * with a count each. A section lists its Sessions with the newest activity first,
 * and a row opens its Session in the centre pane.
 */
export const ThreadsList = ({
  entries,
  focusedId,
  now,
  onPick,
  projectId,
}: {
  /** The Sessions to group: the project's, without the major one. */
  readonly entries: readonly SessionEntry[];
  readonly focusedId?: string;
  readonly now: number;
  /** Called when a row opens its Session. */
  readonly onPick: () => void;
  readonly projectId: string;
}) => {
  const groups = groupThreads(entries);
  return (
    <div className="space-y-3">
      {THREAD_BUCKETS.map((bucket) => (
        <section aria-labelledby={`threads-${bucket}`} key={bucket}>
          <h2
            className="flex items-center justify-between px-1 text-[11px] font-normal uppercase tracking-wider text-muted-foreground"
            id={`threads-${bucket}`}
          >
            <span>{SECTION_TITLES[bucket]}</span>
            <span data-count={bucket}>{groups[bucket].length}</span>
          </h2>
          <ul>
            {groups[bucket].map((entry) => (
              <Thread
                bucket={bucket}
                entry={entry}
                focusedId={focusedId}
                key={entry.session.id}
                now={now}
                onPick={onPick}
                projectId={projectId}
              />
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
};
