import { posix } from "node:path";

import type { FileIdentity, ResolverFiles } from "../worker-folders/index.js";

/** One entry of a fake file system: a folder or file with its device and inode, or a link. */
export type FakeEntry =
  { readonly identity: readonly [number, number] } | { readonly link: string };

const missing = (path: string): Error =>
  Object.assign(new Error(`ENOENT: no such file or directory, '${path}'`), {
    code: "ENOENT",
  });

const throwMissing = (path: string): never => {
  throw missing(path);
};

/**
 * The platform facts a Linux host cannot hold, such as macOS's data volume,
 * for the resolver to read on any host: `/` is `[1, 2]` unless an entry
 * names it, and every other path is missing. The resolver expands links
 * itself and asks `realpath` and `stat` about link-free paths alone, so
 * those two keep the spelling given and refuse a link.
 * @param entries Each absolute path and what lies there.
 * @returns The calls the resolver makes.
 */
export const fakeFileSystem = (
  entries: Readonly<Record<string, FakeEntry>>,
): ResolverFiles => {
  const table = new Map<string, FakeEntry>([
    ["/", { identity: [1, 2] }],
    ...Object.entries(entries),
  ]);
  const entry = (path: string): FakeEntry =>
    table.get(posix.normalize(path)) ?? throwMissing(path);
  const identity = (path: string): FileIdentity => {
    const found = entry(path);
    if ("link" in found) throw missing(path);
    return { dev: BigInt(found.identity[0]), ino: BigInt(found.identity[1]) };
  };
  return {
    lstat: (path) => ({ isSymbolicLink: () => "link" in entry(path) }),
    readlink: (path) => {
      const found = entry(path);
      if ("link" in found) return found.link;
      throw missing(path);
    },
    realpath: (path) => {
      identity(path);
      return posix.normalize(path);
    },
    stat: identity,
  };
};
