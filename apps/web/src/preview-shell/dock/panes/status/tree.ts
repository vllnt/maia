import type { FileNode } from "../..";

/** One visible line of the file tree. */
export type TreeRow = {
  readonly depth: number;
  readonly expanded: boolean;
  readonly node: FileNode;
};

/** The tree's visible rows, depth first; an expanded folder shows its entries. */
export const treeRowsOf = (
  nodes: readonly FileNode[],
  expanded: ReadonlySet<string>,
  depth = 0,
): readonly TreeRow[] =>
  nodes.flatMap((node) => {
    const open = node.children !== undefined && expanded.has(node.path);
    const row = { depth, expanded: open, node };
    return open
      ? [row, ...treeRowsOf(node.children ?? [], expanded, depth + 1)]
      : [row];
  });

/** Every folder that leads to a changed file, so the tree opens on the work. */
export const changedFoldersOf = (
  nodes: readonly FileNode[],
): readonly string[] =>
  nodes.flatMap((node) => {
    if (node.children === undefined) return [];
    const inner = changedFoldersOf(node.children);
    const changedHere = node.children.some(
      (child) => child.children === undefined && child.change !== undefined,
    );
    return changedHere || inner.length > 0 ? [node.path, ...inner] : [];
  });

/** The first changed file, else the first file: what the preview opens on. */
export const firstFileOf = (nodes: readonly FileNode[]): string | undefined => {
  const files = treeRowsOf(nodes, new Set(changedFoldersOf(nodes)))
    .map(({ node }) => node)
    .filter((node) => node.children === undefined);
  return (files.find((node) => node.change !== undefined) ?? files[0])?.path;
};

/** The set with `path` added when absent and removed when present: a folder's fold toggle. */
export const toggledIn = (
  set: ReadonlySet<string>,
  path: string,
): ReadonlySet<string> => {
  const next = new Set(set);
  if (next.has(path)) next.delete(path);
  else next.add(path);
  return next;
};
