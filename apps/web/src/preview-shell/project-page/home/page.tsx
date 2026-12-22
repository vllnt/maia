"use client";

import { type ReactNode, useState } from "react";

import type { StatusTone } from "@maiaos/client-core/status-tone";
import {
  PROJECT_PAGE_HOME_SLUG,
  type ProjectPage,
  type ProjectPageBlock,
  type ProjectPageLive,
} from "@maiaos/protocol";
import {
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@vllnt/ui";
import { Ellipsis, History as HistoryIcon } from "lucide-react";

import { ListRowBody, listRowClass } from "../../../rows";
import { MessageBody } from "../../conversation/message";
import {
  FOCUS_RING,
  FoldToggle,
  HOVER,
  META_TEXT,
  MUTED,
  PAD_X,
  ROW_TEXT,
  SESSION_LIST_INLINE,
} from "../../dock";
import { useFrameData } from "../../frame";
import { listedSessionOf } from "../../session-card";
import { StatusChip } from "../../settings";
import { Author } from "../model";
import { Chart, Sparkline } from "../model";
import {
  agoOf,
  type LiveRow,
  liveRowsOf,
  type PageView,
  refusalText,
  type SessionTitleOf,
  TONE_OF,
} from "../model";

import { HistoryDrawer } from "./history";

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
      {body.sparkline === undefined ? null : (
        <Sparkline points={body.sparkline} />
      )}{" "}
      <span className={MUTED}>measured {agoOf(body.measuredAt, now)}</span>
      <Stale stale={stale} />
    </p>
  );

const CALLOUT_TONE = {
  danger: "broken",
  info: "off",
  ok: "ok",
  warn: "needs-you",
} as const satisfies Record<BlockOf<"callout">["body"]["tone"], StatusTone>;

/** A notice headed by its tone as a status; the tone's name heads it when it has no title. */
const CalloutBody = ({ body }: BlockOf<"callout">) => (
  <div className="space-y-1" role="note">
    <StatusChip plain tone={CALLOUT_TONE[body.tone]}>
      <span className="min-w-0 break-words">{body.title ?? body.tone}</span>
    </StatusChip>
    <p className="break-words">{body.text}</p>
  </div>
);

const KvBody = ({ body }: BlockOf<"kv">) => (
  <dl className="grid grid-cols-[minmax(0,max-content)_minmax(0,1fr)] gap-x-3 gap-y-1">
    {body.items.map((item, index) => (
      <div className="contents" key={index}>
        <dt className={cn(MUTED, "break-words")}>{item.key}</dt>
        <dd className="m-0 break-words">{item.value}</dd>
      </div>
    ))}
  </dl>
);

/** A Page's Markdown: no link targets beyond URLs, and fenced HTML shown as code, never run. */
const NO_LINKS = {};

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

/** The rows a live block shows until the person opens it; the rest wait behind "Show all". */
const SHOWN_ROWS = 5;

/** The listed Sessions' titles, so a live row names a Session as every list does. */
const useSessionTitle = (): SessionTitleOf => {
  const data = useFrameData();
  return (sessionId) =>
    data === undefined ? undefined : listedSessionOf(data, sessionId)?.title;
};

/** A live row's muted line: its state, then its detail. */
const subtitleOf = ({ detail, state }: LiveRow) =>
  detail === undefined ? state : `${state} · ${detail}`;

/**
 * A live block as the Node read it for this reader: its first rows, as a
 * table for the `table` view and the shell's list rows for the others, with
 * "Show all" past the fold, or why it shows none.
 */
const LiveBody = ({
  body,
  live,
}: BlockOf<"live"> & { readonly live?: ProjectPageLive }) => {
  const titleOf = useSessionTitle();
  const [open, setOpen] = useState(false);
  if (live === undefined)
    return <p className={MUTED}>Live from {body.operation}.</p>;
  if ("refused" in live)
    return (
      <p className={MUTED} data-refused={live.refused}>
        Not shown: {refusalText(live.refused)}
      </p>
    );
  const read = liveRowsOf(live.result, titleOf);
  if (read.length === 0) return <p className={MUTED}>Nothing here yet.</p>;
  const rows = open ? read : read.slice(0, SHOWN_ROWS);
  const fold =
    read.length > SHOWN_ROWS ? (
      <FoldToggle
        onToggle={() => {
          setOpen(!open);
        }}
        open={open}
        total={read.length}
      />
    ) : null;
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
        {fold}
      </div>
    );
  return (
    <div>
      <ul>
        {rows.map((row) => (
          <li
            className={listRowClass({ pressable: false, twoLines: true })}
            key={row.key}
          >
            <ListRowBody
              subtitle={subtitleOf(row)}
              subtitleText={subtitleOf(row)}
              title={row.label}
              titleText={row.label}
            />
          </li>
        ))}
      </ul>
      {fold}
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
        <MessageBody
          context={NO_LINKS}
          previews={false}
          text={block.body.text}
        />
      );
    case "callout":
      return <CalloutBody {...block} />;
    case "kv":
      return <KvBody {...block} />;
    case "chart":
      return <Chart body={block.body} />;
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

/**
 * What the Home shows in place of two of its live blocks: the panel's full
 * Session list for its Sessions block and the goals line for its goals
 * block, the same the rail reads, rather than a short read of each.
 */
export type HomeShared = {
  readonly goals?: ReactNode;
  readonly sessions?: ReactNode;
};

/** The shared view a Home block shows instead of its own read, if any. */
const sharedOf = (block: ProjectPageBlock, shared?: HomeShared) => {
  if (shared === undefined || block.type !== "live") return;
  if (block.body.operation === "session.list") return shared.sessions;
  return block.body.operation === "goal.list" ? shared.goals : undefined;
};

const Block = ({
  block,
  evaluated,
  now,
  shared,
}: {
  readonly block: ProjectPageBlock;
  readonly evaluated: Evaluated;
  readonly now?: number;
  readonly shared?: HomeShared;
}) => {
  const instead = sharedOf(block, shared);
  return (
    <article
      aria-label={block.purpose}
      className={cn(
        ROW_TEXT,
        "space-y-1 py-2",
        instead === undefined ? PAD_X : undefined,
      )}
      data-block={block.id}
    >
      <h4
        className={cn(
          META_TEXT,
          MUTED,
          instead === undefined ? undefined : PAD_X,
        )}
      >
        {block.purpose}
      </h4>
      {instead === undefined ? (
        <BlockBody
          block={block}
          evaluated={evaluated}
          {...(now === undefined ? {} : { now })}
        />
      ) : (
        <div className={SESSION_LIST_INLINE}>{instead}</div>
      )}
    </article>
  );
};

/** What a person can do to the open page, from its header; the Home neither moves nor archives. */
export type PageActions = {
  readonly onArchive?: () => void;
  readonly onMoveLeft?: () => void;
  readonly onMoveRight?: () => void;
  readonly onRename: () => void;
};

const MENU_BUTTON = cn(
  "inline-flex size-11 shrink-0 items-center justify-center rounded-[var(--radius-control)] md:size-7",
  HOVER,
  FOCUS_RING,
);

const ActionsMenu = ({
  actions,
  page,
}: {
  readonly actions: PageActions;
  readonly page: ProjectPage;
}) => {
  const { onArchive, onMoveLeft, onMoveRight, onRename } = actions;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          aria-label={`Page actions for ${page.title}`}
          className={MENU_BUTTON}
          type="button"
        >
          <Ellipsis aria-hidden="true" className="size-4" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onSelect={onRename}>Rename</DropdownMenuItem>
        {page.slug === PROJECT_PAGE_HOME_SLUG ? null : (
          <>
            <DropdownMenuItem
              disabled={onMoveLeft === undefined}
              onSelect={onMoveLeft}
            >
              Move left
            </DropdownMenuItem>
            <DropdownMenuItem
              disabled={onMoveRight === undefined}
              onSelect={onMoveRight}
            >
              Move right
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={onArchive}>Archive</DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
};

/**
 * One page: its title and purpose, when and by whom it last changed, its
 * blocks, and its History drawer, folded until the person opens it. With
 * `actions`, the header offers Rename, Move and Archive; with `onRestore`,
 * each older revision offers Restore.
 */
export const PageBody = ({
  actions,
  now,
  onRestore,
  shared,
  view,
}: {
  readonly actions?: PageActions;
  readonly now?: number;
  readonly onRestore?: (toRevision: string) => void;
  readonly shared?: HomeShared;
  readonly view: PageView;
}) => {
  const [history, setHistory] = useState(false);
  const { page } = view;
  return (
    <div className="pb-3">
      <header className={cn(PAD_X, "flex items-start gap-x-2 py-3")}>
        <div className="min-w-0 flex-1 space-y-1">
          <h3 className="text-base font-medium break-words">{page.title}</h3>
          <p className={cn(META_TEXT, MUTED)}>{page.purpose}</p>
          <div className={META_TEXT} data-testid="page-updated">
            Revision {page.revision}, last changed by{" "}
            <Author actor={page.updatedBy} />{" "}
            <time dateTime={page.updatedAt} title={page.updatedAt}>
              {agoOf(page.updatedAt, now)}
            </time>
          </div>
        </div>
        <button
          aria-controls={`history-${page.id}`}
          aria-expanded={history}
          aria-label="History"
          className={MENU_BUTTON}
          onClick={() => {
            setHistory(!history);
          }}
          title="History"
          type="button"
        >
          <HistoryIcon aria-hidden="true" className="size-4" />
        </button>
        {actions === undefined ? null : (
          <ActionsMenu actions={actions} page={page} />
        )}
      </header>
      {history ? (
        <HistoryDrawer
          id={`history-${page.id}`}
          view={view}
          {...(now === undefined ? {} : { now })}
          {...(onRestore === undefined ? {} : { onRestore })}
        />
      ) : null}
      {page.blocks.map((block) => (
        <Block
          block={block}
          evaluated={view}
          key={block.id}
          {...(now === undefined ? {} : { now })}
          {...(shared === undefined ? {} : { shared })}
        />
      ))}
    </div>
  );
};
