// stand-in for @vllnt/ui-native TreeView (D-226); replace, don't extend
import type { ReactNode } from "react";

export type TreeViewNode = {
  readonly disabled?: boolean;
  /** Shown after the label, outside the row's own button. */
  readonly icon?: ReactNode;
  readonly id: string;
  readonly label: string;
  readonly nodes?: readonly TreeViewNode[];
};

/** A row that shows, with its depth and the row it opens from. */
export type TreeRowModel = {
  readonly level: number;
  readonly node: TreeViewNode;
  readonly parentId?: string;
};

export type TreeKeyAction =
  | { readonly id: string; readonly kind: "focus" }
  | { readonly id: string; readonly kind: "toggle" };

type Place = { readonly level: number; readonly parentId?: string };

const rowsAt = (
  nodes: readonly TreeViewNode[],
  expandedIds: readonly string[],
  place: Place,
): readonly TreeRowModel[] =>
  nodes.flatMap((node) => [
    { ...place, node },
    ...(expandedIds.includes(node.id)
      ? rowsAt(node.nodes ?? [], expandedIds, {
          level: place.level + 1,
          parentId: node.id,
        })
      : []),
  ]);

/** The rows a person sees, in order: an open node comes before its children. */
export const visibleRows = (
  nodes: readonly TreeViewNode[],
  expandedIds: readonly string[],
): readonly TreeRowModel[] => rowsAt(nodes, expandedIds, { level: 1 });

/** A disabled row's button ignores focus, so no key may aim at it. */
const focusable = ({ node }: TreeRowModel): boolean => node.disabled !== true;

const focusOn = (row: TreeRowModel | undefined): TreeKeyAction | undefined =>
  row === undefined ? undefined : { id: row.node.id, kind: "focus" };

/** The closest row above a row's parent that can take focus, if any. */
const focusableAbove = (
  rows: readonly TreeRowModel[],
  parentId: string | undefined,
): TreeRowModel | undefined => {
  const parent = rows.find(({ node }) => node.id === parentId);
  if (parent === undefined || focusable(parent)) return parent;
  return focusableAbove(rows, parent.parentId);
};

/** The first row directly below the row at `position` that can take focus. */
const focusableChild = (
  rows: readonly TreeRowModel[],
  position: number,
): TreeRowModel | undefined =>
  rows
    .slice(position + 1)
    .find(
      (child) => child.parentId === rows[position]?.node.id && focusable(child),
    );

/** What an arrow key does on a row; the other keys belong to its buttons. */
export const keyAction = (
  view: {
    readonly expandedIds: readonly string[];
    readonly rows: readonly TreeRowModel[];
  },
  position: number,
  key: string,
): TreeKeyAction | undefined => {
  const { expandedIds, rows } = view;
  const row = rows[position];
  if (row === undefined) return undefined;
  const expandable = (row.node.nodes?.length ?? 0) > 0;
  const open = expandable && expandedIds.includes(row.node.id);
  const toggle = { id: row.node.id, kind: "toggle" } as const;
  switch (key) {
    case "ArrowDown":
      return focusOn(rows.slice(position + 1).find(focusable));
    case "ArrowLeft":
      return open ? toggle : focusOn(focusableAbove(rows, row.parentId));
    case "ArrowRight":
      if (!expandable) return undefined;
      return open ? focusOn(focusableChild(rows, position)) : toggle;
    case "ArrowUp":
      return focusOn(rows.slice(0, position).findLast(focusable));
    default:
      return undefined;
  }
};
