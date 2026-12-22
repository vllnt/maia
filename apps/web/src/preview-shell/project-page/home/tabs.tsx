"use client";

import { type KeyboardEvent, useEffect, useRef } from "react";

import {
  PROJECT_PAGE_HOME_SLUG,
  type ProjectPageSummary,
} from "@maiaos/protocol";
import {
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@vllnt/ui";
import { Ellipsis, Plus } from "lucide-react";

import {
  FOCUS_RING,
  HOVER,
  META_TEXT,
  MUTED,
  PAD_X,
  SELECTED,
} from "../../dock";

/** The drag payload of a page tab: its page id, under a type no other drop target reads. */
const DRAG_TYPE = "application/x-maia-page";

/** A chip, not a tab: small and rounded so the row never reads as the panel's own tabs; 44 px tall on a phone. */
const CHIP =
  "inline-flex min-h-11 shrink-0 items-center gap-x-1.5 rounded-full border border-[oklch(var(--shell-divider))] px-3 md:min-h-7 md:px-2.5";

export type PageTabsProps = {
  /** The archived pages: the "All pages" menu offers each back. */
  readonly archived: readonly ProjectPageSummary[];
  /** Pages added since the person first saw the row and not opened yet: each carries a dot. */
  readonly fresh: ReadonlySet<string>;
  /** Whether the person may change the pages here: `+`, drag and the move keys. */
  readonly offered: boolean;
  /** Opens the form for a new page. */
  readonly onAdd: () => void;
  /** Moves a page next to another: the tab dropped on, or one step by Alt+Arrow. */
  readonly onDrop: (pageId: string, targetId: string) => void;
  readonly onOpen: (page: ProjectPageSummary) => void;
  readonly onRestore: (page: ProjectPageSummary) => void;
  readonly onStep: (pageId: string, direction: "left" | "right") => void;
  /** The open page's id. */
  readonly open: string;
  /** The active pages, the Home first, then the others in the Project's order. */
  readonly pages: readonly ProjectPageSummary[];
};

const STEP_KEYS: Readonly<Record<string, "left" | "right">> = {
  ArrowLeft: "left",
  ArrowRight: "right",
};

const Chip = ({
  fresh,
  movable,
  onDrop,
  onOpen,
  onStep,
  open,
  page,
}: {
  readonly fresh: boolean;
  readonly movable: boolean;
  readonly onDrop: (pageId: string) => void;
  readonly onOpen: () => void;
  readonly onStep: (direction: "left" | "right") => void;
  readonly open: boolean;
  readonly page: ProjectPageSummary;
}) => {
  const home = page.slug === PROJECT_PAGE_HOME_SLUG;
  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    const direction = STEP_KEYS[event.key];
    if (!event.altKey || direction === undefined || !movable || home) return;
    event.preventDefault();
    onStep(direction);
  };
  return (
    <button
      aria-current={open ? "page" : undefined}
      aria-keyshortcuts={
        movable && !home ? "Alt+ArrowLeft Alt+ArrowRight" : undefined
      }
      className={cn(
        CHIP,
        META_TEXT,
        HOVER,
        FOCUS_RING,
        open ? SELECTED : undefined,
      )}
      data-page-chip={page.slug}
      draggable={movable ? !home : false}
      onClick={onOpen}
      onDragOver={(event) => {
        if (movable && event.dataTransfer.types.includes(DRAG_TYPE))
          event.preventDefault();
      }}
      onDragStart={(event) => {
        event.dataTransfer.setData(DRAG_TYPE, page.id);
        event.dataTransfer.effectAllowed = "move";
      }}
      onDrop={(event) => {
        const dragged = event.dataTransfer.getData(DRAG_TYPE);
        if (dragged === "") return;
        event.preventDefault();
        onDrop(dragged);
      }}
      onKeyDown={onKeyDown}
      title={page.purpose}
      type="button"
    >
      <span className="max-w-40 truncate">{page.title}</span>
      {fresh ? (
        <span
          aria-label="new"
          className="size-1.5 shrink-0 rounded-full bg-[oklch(var(--status-unread))]"
          role="img"
        />
      ) : null}
    </button>
  );
};

/** The "All pages" menu: every active page to open, then the archived ones to bring back. */
const AllPages = ({
  archived,
  offered,
  onOpen,
  onRestore,
  pages,
}: Pick<
  PageTabsProps,
  "archived" | "offered" | "onOpen" | "onRestore" | "pages"
>) => (
  <DropdownMenu>
    <DropdownMenuTrigger asChild>
      <button
        aria-label="All pages"
        className={cn(CHIP, META_TEXT, HOVER, FOCUS_RING, "px-2 md:px-1.5")}
        type="button"
      >
        <Ellipsis aria-hidden="true" className="size-3.5" />
      </button>
    </DropdownMenuTrigger>
    <DropdownMenuContent align="end" className="max-h-80 overflow-y-auto">
      <DropdownMenuLabel>Pages</DropdownMenuLabel>
      {pages.map((page) => (
        <DropdownMenuItem
          key={page.id}
          onSelect={() => {
            onOpen(page);
          }}
        >
          {page.title}
        </DropdownMenuItem>
      ))}
      <DropdownMenuSeparator />
      <DropdownMenuLabel>{`Archived (${String(archived.length)})`}</DropdownMenuLabel>
      {archived.length === 0 ? (
        <p className={cn(META_TEXT, MUTED, "px-2 pb-1.5")}>
          No archived pages.
        </p>
      ) : (
        archived.map((page) => (
          <DropdownMenuItem
            disabled={!offered}
            key={page.id}
            onSelect={() => {
              onRestore(page);
            }}
          >
            {`Restore ${page.title}`}
          </DropdownMenuItem>
        ))
      )}
    </DropdownMenuContent>
  </DropdownMenu>
);

/**
 * The Home tab's own row of pages, apart from the panel's tabs: the Home
 * first, then the Project's other pages in their order, then `+` and the
 * "All pages" menu. A tab opens its page; a person drags a tab onto another,
 * or presses Alt+Left or Alt+Right on it, to move it. The tabs scroll
 * sideways when wider than the panel, with the open one in view; on a
 * phone, where the panel is a full-width drawer, they wrap onto more rows
 * instead, so the drawer never scrolls sideways. `+` and the menu stay at
 * the end of the row.
 */
export const PageTabs = ({
  archived,
  fresh,
  offered,
  onAdd,
  onDrop,
  onOpen,
  onRestore,
  onStep,
  open,
  pages,
}: PageTabsProps) => {
  const list = useRef<HTMLUListElement>(null);
  useEffect(() => {
    list.current
      ?.querySelector('[aria-current="page"]')
      ?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [open]);
  return (
    <nav
      aria-label="Project pages"
      className={cn(
        PAD_X,
        "flex items-center gap-x-1.5 border-b border-[oklch(var(--shell-divider))] py-2",
      )}
    >
      <ul
        className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5 p-0.5 md:flex-nowrap md:overflow-x-auto md:overscroll-x-contain"
        ref={list}
      >
        {pages.map((page) => (
          <li key={page.id}>
            <Chip
              fresh={fresh.has(page.id)}
              movable={offered}
              onDrop={(dragged) => {
                onDrop(dragged, page.id);
              }}
              onOpen={() => {
                onOpen(page);
              }}
              onStep={(direction) => {
                onStep(page.id, direction);
              }}
              open={page.id === open}
              page={page}
            />
          </li>
        ))}
      </ul>
      {offered ? (
        <button
          aria-label="New page"
          className={cn(CHIP, META_TEXT, HOVER, FOCUS_RING, "px-2 md:px-1.5")}
          onClick={onAdd}
          type="button"
        >
          <Plus aria-hidden="true" className="size-3.5" />
        </button>
      ) : null}
      <AllPages
        archived={archived}
        offered={offered}
        onOpen={onOpen}
        onRestore={onRestore}
        pages={pages}
      />
    </nav>
  );
};
