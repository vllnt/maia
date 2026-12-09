import { posix } from "node:path";

import type { FileIdentity, ResolverFiles } from "../worker-folders/index.js";

/** One entry of a fake file system: a folder or file with its device and inode, or a link. */
export type FakeEntry =
  { readonly identity: readonly [number, number] } | { readonly link: string };

type Table = ReadonlyMap<string, FakeEntry>;

/** More links than Linux follows in one path is a loop. */
const MAXIMUM_HOPS = 40;

const missing = (path: string): Error =>
  Object.assign(new Error(`ENOENT: no such file or directory, '${path}'`), {
    code: "ENOENT",
  });

const entryAt = (table: Table, path: string): FakeEntry => {
  const found = table.get(posix.normalize(path));
  if (found === undefined) throw missing(path);
  return found;
};

/** Where a walk stands: the folder reached, the names left and the links followed. */
type Walk = {
  readonly current: string;
  readonly hops: number;
  readonly names: readonly string[];
};

/** Walks the names left one at a time, expanding each link before the names after it. */
const resolveFrom = (table: Table, { current, hops, names }: Walk): string => {
  const [name, ...rest] = names;
  if (name === undefined) return current;
  if (name === "." || name === "..")
    return resolveFrom(table, {
      current: name === "." ? current : posix.dirname(current),
      hops,
      names: rest,
    });
  const next = posix.join(current, name);
  const found = entryAt(table, next);
  if (!("link" in found))
    return resolveFrom(table, { current: next, hops, names: rest });
  if (hops >= MAXIMUM_HOPS) throw missing(next);
  return resolveFrom(table, {
    current: found.link.startsWith("/") ? "/" : current,
    hops: hops + 1,
    names: [...found.link.split("/").filter(Boolean), ...rest],
  });
};

const realpathIn = (table: Table, path: string): string =>
  resolveFrom(table, {
    current: "/",
    hops: 0,
    names: path.split("/").filter(Boolean),
  });

const identityIn = (table: Table, path: string): FileIdentity => {
  const found = entryAt(table, realpathIn(table, path));
  if ("link" in found) throw missing(path);
  return { dev: BigInt(found.identity[0]), ino: BigInt(found.identity[1]) };
};

/**
 * A POSIX file system made of the entries given, for the resolver to read
 * on any host: `/` is `[1, 2]` unless an entry names it, and every other
 * path is missing. `realpath` follows links and keeps every other
 * spelling, as macOS keeps its data volume's.
 * @param entries Each absolute path and what lies there.
 * @returns The calls the resolver makes.
 */
export const fakeFileSystem = (
  entries: Readonly<Record<string, FakeEntry>>,
): ResolverFiles => {
  const table: Table = new Map<string, FakeEntry>([
    ["/", { identity: [1, 2] }],
    ...Object.entries(entries),
  ]);
  return {
    lstat: (path) => {
      const found = entryAt(table, path);
      return { isSymbolicLink: () => "link" in found };
    },
    readlink: (path) => {
      const found = entryAt(table, path);
      if (!("link" in found)) throw missing(path);
      return found.link;
    },
    realpath: (path) => realpathIn(table, path),
    stat: (path) => identityIn(table, path),
  };
};
