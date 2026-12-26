"use client";

import { type ReactNode, useState } from "react";

import {
  PROJECT_PAGE_HOME_SLUG,
  type ProjectPage,
  type ProjectPageBlock,
} from "@maiaos/protocol";
import {
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@vllnt/ui";
import { Ellipsis, History as HistoryIcon } from "lucide-react";

import {
  FOCUS_RING,
  HOVER,
  META_TEXT,
  MUTED,
  PAD_X,
  ROW_TEXT,
  SESSION_LIST_INLINE,
} from "../../dock";
import { Author } from "../model";
import { agoOf, type PageView } from "../model";

import { BlockBody, type Evaluated } from "./block-bodies";
import { HistoryDrawer } from "./history";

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
