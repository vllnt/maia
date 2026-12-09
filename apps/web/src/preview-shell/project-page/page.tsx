"use client";

import { useState } from "react";

import type {
  ProjectPageActor,
  ProjectPageBlock,
  ProjectPageLive,
  ProjectPageSummary,
} from "@maiaos/protocol";
import { cn } from "@vllnt/ui";

import {
  FOCUS_RING,
  HomeSection,
  HOVER,
  META_TEXT,
  MUTED,
  PAD_X,
  ROW_TEXT,
  SELECTED,
} from "../dock";
import { useFrameData } from "../frame";
import { SkeletonRows } from "../onboarding";
import { listedSessionOf, SessionHoverCard } from "../session-card";
import { ActionButton, Notice, StatusChip } from "../settings";

import {
  agoOf,
  authorOf,
  HOME_SLUG,
  liveRowsOf,
  pageChoicesOf,
  type PageHistoryEntry,
  type PageView,
  refusalText,
  TONE_OF,
} from "./model";
import { usePageReader } from "./slot";

type BlockOf<TType extends ProjectPageBlock["type"]> = Extract<
  ProjectPageBlock,
  { readonly type: TType }
>;

const LINK = "underline underline-offset-2";

const StatusBody = ({ body }: BlockOf<"status">) => (
  <ul className="space-y-1">
    {body.items.map((item) => (
      <li className="flex flex-wrap items-center gap-x-2" key={item.label}>
        <StatusChip plain tone={TONE_OF[item.tone]}>
          {item.link === undefined ? (
            item.label
          ) : (
            <a
              className={LINK}
              href={item.link}
              rel="noreferrer"
              target="_blank"
            >
              {item.label}
            </a>
          )}
        </StatusChip>
        {item.detail === undefined ? null : (
          <span className={MUTED}>{item.detail}</span>
        )}
      </li>
    ))}
  </ul>
);

const TableBody = ({ body }: BlockOf<"table">) => (
  <div className="overflow-x-auto">
    <table className="w-full text-left">
      <thead>
        <tr>
          {body.columns.map((column) => (
            <th className={cn(MUTED, "pr-3 font-normal")} key={column.key}>
              {column.label}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {body.rows.map((row, index) => (
          <tr key={index}>
            {row.map((cell, column) => (
              <td className="pr-3 tabular-nums" key={column}>
                {String(cell)}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  </div>
);

/** The Node marks a measured metric stale once its freshness ran out; an unmeasured one says so already. */
const Stale = ({ stale }: { readonly stale: boolean }) =>
  stale ? (
    <>
      {" "}
      <StatusChip tone="needs-you">Stale</StatusChip>
    </>
  ) : null;

const MetricBody = ({
  body,
  now,
  stale,
}: BlockOf<"metric"> & { readonly now?: number; readonly stale: boolean }) =>
  body.value === undefined || body.measuredAt === undefined ? (
    <p className={MUTED}>Not measured yet.</p>
  ) : (
    <p>
      <span className="text-base tabular-nums">
        {String(body.value)}
        {body.unit === undefined ? "" : ` ${body.unit}`}
      </span>{" "}
      <span className={MUTED}>measured {agoOf(body.measuredAt, now)}</span>
      <Stale stale={stale} />
    </p>
  );

const LinksBody = ({ body }: BlockOf<"links">) => (
  <ul className="space-y-1">
    {body.items.map((item) => (
      <li key={item.url}>
        <a className={LINK} href={item.url} rel="noreferrer" target="_blank">
          {item.label}
        </a>
      </li>
    ))}
  </ul>
);

/** The rows a live block shows; the rest it counts, so a long read stays a glance. */
const SHOWN_ROWS = 5;

const More = ({ rows }: { readonly rows: number }) =>
  rows > SHOWN_ROWS ? (
    <p className={MUTED}>and {String(rows - SHOWN_ROWS)} more</p>
  ) : null;

/**
 * A live block as the Node read it for this reader: its first rows, as a
 * table for the `table` view and a compact list for the others, or why it
 * shows none.
 */
const LiveBody = ({
  body,
  live,
}: BlockOf<"live"> & { readonly live?: ProjectPageLive }) => {
  if (live === undefined)
    return <p className={MUTED}>Live from {body.operation}.</p>;
  if ("refused" in live)
    return (
      <p className={MUTED} data-refused={live.refused}>
        Not shown: {refusalText(live.refused)}
      </p>
    );
  const read = liveRowsOf(live.result);
  if (read.length === 0) return <p className={MUTED}>Nothing here yet.</p>;
  const rows = read.slice(0, SHOWN_ROWS);
  if (body.view === "table")
    return (
      <div className="overflow-x-auto">
        <table className="w-full text-left">
          <tbody>
            {rows.map((row) => (
              <tr key={row.key}>
                <td className="pr-3 break-words">{row.label}</td>
                <td className={cn(MUTED, "pr-3")}>{row.state}</td>
                <td className={MUTED}>{row.detail ?? ""}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <More rows={read.length} />
      </div>
    );
  return (
    <div className="space-y-1">
      <ul className="space-y-1">
        {rows.map((row) => (
          <li className="flex flex-wrap items-baseline gap-x-2" key={row.key}>
            <span className="min-w-0 break-words">{row.label}</span>
            <span className={MUTED}>
              {row.state}
              {row.detail === undefined ? "" : ` · ${row.detail}`}
            </span>
          </li>
        ))}
      </ul>
      <More rows={read.length} />
    </div>
  );
};

/** What the Node read for the Page's live and metric blocks. */
type Evaluated = Pick<PageView, "live" | "metrics">;

/** A live block's evaluation, absent when the Node gave none. */
const liveOf = (evaluated: Evaluated, blockId: string) => {
  const live = evaluated.live[blockId];
  return live === undefined ? {} : { live };
};

/** A block's body in its type's shape; text stays text, never markup. */
const BlockBody = ({
  block,
  evaluated,
  now,
}: {
  readonly block: ProjectPageBlock;
  readonly evaluated: Evaluated;
  readonly now?: number;
}) => {
  switch (block.type) {
    case "markdown":
      return (
        <p className="whitespace-pre-wrap break-words">{block.body.text}</p>
      );
    case "status":
      return <StatusBody {...block} />;
    case "table":
      return <TableBody {...block} />;
    case "metric":
      return (
        <MetricBody
          {...block}
          stale={evaluated.metrics[block.id]?.stale === true}
          {...(now === undefined ? {} : { now })}
        />
      );
    case "links":
      return <LinksBody {...block} />;
    case "live":
      return <LiveBody {...block} {...liveOf(evaluated, block.id)} />;
  }
};

const Block = ({
  block,
  evaluated,
  now,
}: {
  readonly block: ProjectPageBlock;
  readonly evaluated: Evaluated;
  readonly now?: number;
}) => (
  <article
    aria-label={block.purpose}
    className={cn(PAD_X, ROW_TEXT, "space-y-1 py-2")}
    data-block={block.id}
  >
    <h4 className={cn(META_TEXT, MUTED)}>{block.purpose}</h4>
    <BlockBody
      block={block}
      evaluated={evaluated}
      {...(now === undefined ? {} : { now })}
    />
  </article>
);

/**
 * Who made a change, by name, with the Session's id on hover; a Session the
 * page lists also opens its card, as in every Session list.
 */
const Author = ({ actor }: { readonly actor: ProjectPageActor }) => {
  const data = useFrameData();
  const { sessionId } = actor;
  const session =
    sessionId === undefined || data === undefined
      ? undefined
      : listedSessionOf(data, sessionId);
  const name = authorOf(actor, session?.title);
  return (
    <span className="inline-block" data-author={sessionId} title={sessionId}>
      {session === undefined ? (
        name
      ) : (
        <SessionHoverCard session={session}>{name}</SessionHoverCard>
      )}
    </span>
  );
};

const Revision = ({
  entry,
  now,
}: {
  readonly entry: PageHistoryEntry;
  readonly now?: number;
}) => (
  <li className={cn(PAD_X, ROW_TEXT, "py-1")} data-revision={entry.revision}>
    <span className="tabular-nums">Revision {entry.revision}</span>
    <span className={MUTED}>
      {" "}
      · <Author actor={entry.actor} />
      {now === undefined ? "" : ` · ${agoOf(entry.at, now)}`}
    </span>
    <p className={cn(META_TEXT, MUTED, "break-words")}>{entry.diffSummary}</p>
  </li>
);

const Ready = ({
  now,
  view,
}: {
  readonly now?: number;
  readonly view: PageView;
}) => {
  const { history, olderRevisions, page } = view;
  return (
    <div className="pb-3">
      <header className={cn(PAD_X, "space-y-1 py-3")}>
        <h3 className="text-base font-medium">{page.title}</h3>
        <p className={cn(META_TEXT, MUTED)}>{page.purpose}</p>
        <div className={META_TEXT} data-testid="page-updated">
          Revision {page.revision}, last changed by{" "}
          <Author actor={page.updatedBy} />{" "}
          <time dateTime={page.updatedAt} title={page.updatedAt}>
            {agoOf(page.updatedAt, now)}
          </time>
        </div>
      </header>
      {page.blocks.map((block) => (
        <Block
          block={block}
          evaluated={view}
          key={block.id}
          {...(now === undefined ? {} : { now })}
        />
      ))}
      <HomeSection
        count={`${String(history.length)}${olderRevisions ? "+" : ""}`}
        title="History"
      >
        <ol aria-label="Revisions, newest first">
          {history.map((entry) => (
            <Revision
              entry={entry}
              key={entry.revision}
              {...(now === undefined ? {} : { now })}
            />
          ))}
        </ol>
      </HomeSection>
    </div>
  );
};

/** The Project's pages as rows, the open one marked; a row opens its page. */
const PageList = ({
  onPick,
  open,
  pages,
}: {
  readonly onPick: (pageId: string) => void;
  /** The open page's id; the Home's until the person picks another. */
  readonly open?: string;
  readonly pages: readonly ProjectPageSummary[];
}) => {
  const selected =
    open ?? pages.find(({ slug }) => slug === HOME_SLUG)?.id ?? "";
  return (
    <HomeSection count={pages.length} title="Pages">
      <ul className={cn(PAD_X, "space-y-0.5")}>
        {pages.map((page) => (
          <li key={page.id}>
            <button
              aria-current={page.id === selected ? "page" : undefined}
              className={cn(
                ROW_TEXT,
                HOVER,
                FOCUS_RING,
                "flex min-h-8 w-full items-center rounded-[var(--radius-control)] px-2 text-left",
                page.id === selected ? SELECTED : undefined,
              )}
              onClick={() => {
                onPick(page.id);
              }}
              type="button"
            >
              <span className="min-w-0 truncate">{page.title}</span>
            </button>
          </li>
        ))}
      </ul>
    </HomeSection>
  );
};

/**
 * The page list above the open page, when the Project has more than its
 * Home; while it loads, nothing, and when the Node could not list, why.
 */
const Pages = ({
  onPick,
  open,
  projectId,
}: {
  readonly onPick: (pageId: string) => void;
  readonly open?: string;
  readonly projectId: string;
}) => {
  const read = usePageReader().usePages(projectId);
  if (read.status === "loading") return null;
  if (read.status === "failed") {
    const { retry, text } = read;
    return (
      <div className={cn(PAD_X, "space-y-2 pt-3")}>
        <Notice live>
          {`Maia could not list the Project's pages. ${text}`}
        </Notice>
        {retry === undefined ? null : (
          <ActionButton onClick={retry}>Try again</ActionButton>
        )}
      </div>
    );
  }
  const pages = pageChoicesOf(read.pages);
  return pages.length < 2 ? null : (
    <PageList
      onPick={onPick}
      pages={pages}
      {...(open === undefined ? {} : { open })}
    />
  );
};

/** One page: a read in flight, why there is none, or the page itself. */
const OpenPage = ({
  pageId,
  projectId,
}: {
  readonly pageId?: string;
  readonly projectId: string;
}) => {
  const reader = usePageReader();
  const read = reader.usePage(projectId, pageId);
  const now = reader.useNow();
  if (read.status === "loading") return <SkeletonRows />;
  if (read.status === "failed") {
    const { retry, text } = read;
    return (
      <div className={cn(PAD_X, "space-y-2 py-3")}>
        <Notice live>{text}</Notice>
        {retry === undefined ? null : (
          <ActionButton onClick={retry}>Try again</ActionButton>
        )}
      </div>
    );
  }
  return <Ready view={read.view} {...(now === undefined ? {} : { now })} />;
};

/**
 * A Project's Page tab: its pages as people and agents keep them, the Home
 * first, then the open page, when and by whom it last changed, and its
 * latest revisions. The tab reads again while it shows, so a routine's
 * rebuild appears without a reload.
 */
export const ProjectPage = ({ projectId }: { readonly projectId: string }) => {
  const [picked, setPicked] = useState<{
    readonly pageId: string;
    readonly projectId: string;
  }>();
  // A page picked in another Project does not follow the tab to this one.
  const pageId = picked?.projectId === projectId ? picked.pageId : undefined;
  return (
    <>
      <Pages
        onPick={(next) => {
          setPicked({ pageId: next, projectId });
        }}
        projectId={projectId}
        {...(pageId === undefined ? {} : { open: pageId })}
      />
      <OpenPage
        key={pageId ?? "home"}
        projectId={projectId}
        {...(pageId === undefined ? {} : { pageId })}
      />
    </>
  );
};
