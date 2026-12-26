import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

type TreeEntry = { readonly directory: true } | { readonly text: string };

/**
 * Each path under `root` with its text, or a directory mark, to prove a
 * launch left a person's own config folder as it found it.
 */
export const treeBytes = async (
  root: string,
): Promise<Record<string, TreeEntry>> => {
  const entries = await readdir(root, { recursive: true, withFileTypes: true });
  const named = await Promise.all(
    entries.map(async (entry): Promise<readonly [string, TreeEntry]> => {
      const path = join(entry.parentPath, entry.name);
      return entry.isDirectory()
        ? [path, { directory: true }]
        : [path, { text: await readFile(path, "utf8") }];
    }),
  );
  return Object.fromEntries(named);
};
