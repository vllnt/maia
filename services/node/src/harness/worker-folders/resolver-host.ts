import { lstatSync, readlinkSync, realpathSync, statSync } from "node:fs";
import nodePath, { type PlatformPath } from "node:path";

/** A file's device and inode: two spellings of one file share them. */
export type FileIdentity = { readonly dev: bigint; readonly ino: bigint };

/** The file system calls the resolver makes; each throws as `node:fs` does. */
export type ResolverFiles = {
  readonly lstat: (path: string) => { readonly isSymbolicLink: () => boolean };
  readonly readlink: (path: string) => string;
  /** The path with its links resolved, in the spelling the operating system stores. */
  readonly realpath: (path: string) => string;
  /** The identity of the path with its links followed. */
  readonly stat: (path: string) => FileIdentity;
};

/** The host's file system. */
const HOST_FILES: ResolverFiles = {
  lstat: (path) => lstatSync(path),
  readlink: (path) => readlinkSync(path),
  realpath: (path) => realpathSync.native(path),
  stat: (path) => {
    const info = statSync(path, { bigint: true });
    return { dev: info.dev, ino: info.ino };
  },
};

/**
 * A path with its links resolved, spelled as the operating system stores
 * it. On macOS that is each folder's own letter case and Unicode form:
 * `fs.realpath` and Effect's `FileSystem.realPath` keep the spelling the
 * caller gave, and Codex and the file systems compare the stored one.
 * Undefined when the path does not resolve.
 */
export const nativeRealpath = (
  path: string,
  files: ResolverFiles = HOST_FILES,
): string | undefined => {
  try {
    return files.realpath(path);
  } catch {
    return undefined;
  }
};

/** The device and inode of a folder, or undefined when the path is not a folder the Node can read. */
export const directoryIdentity = (path: string): FileIdentity | undefined => {
  try {
    const info = statSync(path, { bigint: true });
    return info.isDirectory() ? { dev: info.dev, ino: info.ino } : undefined;
  } catch {
    return undefined;
  }
};

/** The platform facts the resolver reads; tests pass `path.win32`, another platform or a fake file system. */
export type ResolverPlatform = {
  readonly files?: ResolverFiles;
  readonly path?: PlatformPath;
  readonly platform?: NodeJS.Platform;
};

/** The resolver's platform with every fact filled in from the host. */
export type Resolver = {
  readonly files: ResolverFiles;
  readonly pathApi: PlatformPath;
  readonly platform: NodeJS.Platform;
};

export const resolverOf = (options: ResolverPlatform): Resolver => ({
  files: options.files ?? HOST_FILES,
  pathApi: options.path ?? nodePath,
  platform: options.platform ?? process.platform,
});

/** The identity of `path` with its links followed; undefined when the Node cannot read it. */
export const fileIdentity = (
  path: string,
  files: ResolverFiles = HOST_FILES,
): FileIdentity | undefined => {
  try {
    return files.stat(path);
  } catch {
    return undefined;
  }
};

/** True when both identities name one file. */
export const sameFile = (
  left: FileIdentity | undefined,
  right: FileIdentity | undefined,
): boolean =>
  left !== undefined && left.dev === right?.dev && left.ino === right.ino;

/**
 * An absolute path as the resolver reads it, or undefined. On Windows a
 * drive-relative (`C:folder`) or root-relative (`\folder`) path and a
 * device path are not absolute; the resolver drops a `\\?\` prefix.
 */
export const absolutePathSpelling = (
  path: string,
  pathApi: PlatformPath = nodePath,
): string | undefined => {
  if (pathApi.sep !== "\\") return pathApi.isAbsolute(path) ? path : undefined;
  const verbatim = path.startsWith("\\\\?\\") ? path.slice(4) : path;
  const plain = verbatim.startsWith("UNC\\")
    ? `\\\\${verbatim.slice(4)}`
    : verbatim;
  return /^[A-Za-z]:[\\/]/u.test(plain) ||
    /^[\\/]{2}[^\\/.?][^\\/]*[\\/][^\\/]+/u.test(plain)
    ? pathApi.normalize(plain)
    : undefined;
};
