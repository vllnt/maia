"use client";

import { type KeyboardEvent, useState } from "react";

import { cn } from "@vllnt/ui";
import {
  ChevronRight,
  File,
  Folder,
  FolderOpen,
  GitBranch,
} from "lucide-react";

import type { DockId, FilesView } from "../..";
import {
  changedFoldersOf,
  firstFileOf,
  toggledIn,
  type TreeRow,
  treeRowsOf,
} from "../status";
import {
  CHANGE_MARK,
  DIVIDER,
  FOCUS_RING,
  HOVER,
  META_TEXT,
  MONO,
  MUTED,
  PAD_X,
  PRIMARY,
  ROW_TEXT,
  SELECTED,
  splitEdgeOf,
  splitOf,
} from "../styles";

const INDENT_PX = 12;
const BASE_INDENT_PX = 10;

const TreeLine = ({
  focused,
  onFocus,
  onPick,
  row,
  selected,
}: {
  readonly focused: boolean;
  readonly onFocus: () => void;
  readonly onPick: (row: TreeRow) => void;
  readonly row: TreeRow;
  readonly selected: boolean;
}) => {
  const { depth, expanded, node } = row;
  const folder = node.children !== undefined;
  const FolderGlyph = expanded ? FolderOpen : Folder;
  const Glyph = folder ? FolderGlyph : File;
  const mark = node.change === undefined ? undefined : CHANGE_MARK[node.change];
  return (
    <li role="none">
      <button
        aria-current={selected ? "true" : undefined}
        aria-expanded={folder ? expanded : undefined}
        aria-level={depth + 1}
        aria-selected={selected}
        className={cn(
          ROW_TEXT,
          HOVER,
          FOCUS_RING,
          "flex h-[26px] w-full items-center gap-x-1.5 rounded-[var(--radius-control)] pr-2 text-left",
          selected ? SELECTED : undefined,
          mark === undefined ? "text-[oklch(var(--shell-text-soft))]" : PRIMARY,
        )}
        onClick={() => {
          onPick(row);
        }}
        onFocus={onFocus}
        role="treeitem"
        style={{ paddingLeft: BASE_INDENT_PX + depth * INDENT_PX }}
        tabIndex={focused ? 0 : -1}
        type="button"
      >
        <ChevronRight
          aria-hidden="true"
          className={cn(
            "h-3 w-3 shrink-0 text-[oklch(var(--shell-text-muted))] transition-transform",
            folder ? undefined : "invisible",
            expanded ? "rotate-90" : undefined,
          )}
          strokeWidth={1.75}
        />
        <Glyph
          aria-hidden="true"
          className="h-3.5 w-3.5 shrink-0 text-[oklch(var(--shell-text-secondary))]"
          strokeWidth={1.5}
        />
        <span className="min-w-0 flex-1 truncate">{node.name}</span>
        {mark === undefined ? null : (
          <span className={cn("font-mono text-[11px]", mark.tone)}>
            {mark.letter}
            <span className="sr-only"> ({node.change})</span>
          </span>
        )}
      </button>
    </li>
  );
};

const Preview = ({
  lines,
  path,
}: {
  readonly lines?: readonly string[];
  readonly path?: string;
}) => (
  <section
    aria-label="File preview"
    className="flex min-h-0 min-w-0 flex-1 flex-col"
  >
    <h3
      className={cn(
        META_TEXT,
        PAD_X,
        DIVIDER,
        "shrink-0 truncate border-b py-1.5 font-mono",
      )}
    >
      {path ?? "No file selected"}
    </h3>
    <div className={cn(MONO, "min-h-0 flex-1 overflow-auto py-2")}>
      {(lines ?? []).map((line, index) => (
        <div className="flex whitespace-pre" key={index}>
          <span
            className={cn(
              MUTED,
              "w-10 shrink-0 select-none pr-3 text-right tabular-nums",
            )}
          >
            {index + 1}
          </span>
          <span className="text-[oklch(var(--shell-text-soft))]">{line}</span>
        </div>
      ))}
      {lines === undefined && path !== undefined ? (
        <p className={cn(META_TEXT, PAD_X)}>No preview for this file yet.</p>
      ) : null}
    </div>
  </section>
);

const handleTreeKey = (
  event: KeyboardEvent<HTMLUListElement>,
  rows: readonly TreeRow[],
  onPick: (row: TreeRow) => void,
) => {
  const items = [
    ...event.currentTarget.querySelectorAll<HTMLElement>('[role="treeitem"]'),
  ];
  const index = items.indexOf(event.target as HTMLElement);
  const row = rows[index];
  if (row === undefined) return;
  if (event.key === "ArrowUp" || event.key === "ArrowDown") {
    items[index + (event.key === "ArrowDown" ? 1 : -1)]?.focus();
  } else if (event.key === "ArrowRight" && row.node.children !== undefined) {
    if (!row.expanded) onPick(row);
    else if (rows[index + 1]?.depth === row.depth + 1)
      items[index + 1]?.focus();
  } else if (event.key === "ArrowLeft") {
    if (row.expanded) onPick(row);
    else
      items[
        rows.slice(0, index).findLastIndex(({ depth }) => depth < row.depth)
      ]?.focus();
  } else return;
  event.preventDefault();
};

type FilesPaneProps = { readonly dock: DockId; readonly view: FilesView };

/** The Session's worktree as a tree, opened on the changed files, beside a preview of the picked file. */
export const FilesPane = ({ dock, view }: FilesPaneProps) => {
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(
    () => new Set(changedFoldersOf(view.tree)),
  );
  const [picked, setPicked] = useState(() => firstFileOf(view.tree));
  const [focusPath, setFocusPath] = useState<string>();
  const rows = treeRowsOf(view.tree, expanded);
  const focusRow = rows.find(({ node }) => node.path === focusPath) ?? rows[0];
  const handlePick = ({ node }: TreeRow) => {
    if (node.children === undefined) setPicked(node.path);
    else setExpanded((open) => toggledIn(open, node.path));
  };
  return (
    <div className={cn("flex h-full min-h-0", splitOf(dock))}>
      <nav
        aria-label="Files"
        className={cn(
          DIVIDER,
          splitEdgeOf(dock),
          "flex max-h-[45%] min-h-0 shrink-0 flex-col md:max-h-none",
          dock === "bottom" ? "md:w-[260px]" : "md:max-h-[45%]",
        )}
      >
        <p
          className={cn(
            META_TEXT,
            PAD_X,
            "flex shrink-0 items-center gap-x-1.5 py-1.5",
          )}
        >
          <GitBranch
            aria-hidden="true"
            className="h-3.5 w-3.5"
            strokeWidth={1.5}
          />
          <span className="truncate font-mono">{view.branch}</span>
        </p>
        <ul
          aria-label="Worktree files"
          className="min-h-0 flex-1 overflow-auto px-1.5 pb-2"
          onKeyDown={(event) => {
            handleTreeKey(event, rows, handlePick);
          }}
          role="tree"
        >
          {rows.map((row) => (
            <TreeLine
              focused={row === focusRow}
              key={row.node.path}
              onFocus={() => {
                setFocusPath(row.node.path);
              }}
              onPick={handlePick}
              row={row}
              selected={row.node.path === picked}
            />
          ))}
        </ul>
      </nav>
      <Preview
        lines={view.contents.find(({ path }) => path === picked)?.lines}
        path={picked}
      />
    </div>
  );
};
