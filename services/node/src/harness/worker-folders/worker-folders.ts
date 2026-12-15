import { lstatSync, readlinkSync, realpathSync, statSync } from "node:fs";
import nodePath, { type PlatformPath } from "node:path";

import { Effect, Predicate } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";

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

/**
 * Where a path lies: its deepest existing part, resolved and spelled as
 * the operating system stores it, the identity of each folder from the
 * root down to that part, and the names not created yet.
 */
export type PathLocation = {
  /** The deepest existing part, links resolved, in its stored spelling. */
  readonly existing: string;
  /** Whether names compare without letter case on the volume of `existing`. */
  readonly foldsCase: boolean;
  /** The root's identity, then each folder's down to `existing`. */
  readonly identities: readonly FileIdentity[];
  /** A link on the way leads to a name that does not exist: a write through it lands wherever the link points. */
  readonly linkToNothing: boolean;
  /** The names below `existing` that do not exist yet. */
  readonly tail: readonly string[];
};

/** The platform facts the resolver reads; tests pass `path.win32`, another platform or a fake file system. */
export type ResolverPlatform = {
  readonly files?: ResolverFiles;
  readonly path?: PlatformPath;
  readonly platform?: NodeJS.Platform;
};

/** The resolver's platform with every fact filled in from the host. */
type Resolver = {
  readonly files: ResolverFiles;
  readonly pathApi: PlatformPath;
  readonly platform: NodeJS.Platform;
};

const resolverOf = (options: ResolverPlatform): Resolver => ({
  files: options.files ?? HOST_FILES,
  pathApi: options.path ?? nodePath,
  platform: options.platform ?? process.platform,
});

/** More links than Linux follows in one path (`MAXSYMLINKS`) is a loop. */
const MAXIMUM_LINK_HOPS = 40;

/** The prefix of macOS's data volume, which `realpath` keeps when a caller spells it. */
const DARWIN_DATA_VOLUME = "/System/Volumes/Data";

const errorCode = (error: unknown): unknown =>
  Predicate.hasProperty(error, "code") ? error.code : undefined;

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

const namesOf = (path: string, pathApi: PlatformPath): string[] =>
  path.split(pathApi.sep === "\\" ? /[\\/]+/u : /\/+/u).filter(Boolean);

const componentsOf = (path: string, pathApi: PlatformPath): string[] =>
  namesOf(path.slice(pathApi.parse(path).root.length), pathApi);

/** The root and each folder down to `path`, outermost first. */
const prefixesOf = (path: string, pathApi: PlatformPath): string[] => {
  const root = pathApi.parse(path).root;
  return componentsOf(path, pathApi).reduce(
    (prefixes, name) => [
      ...prefixes,
      pathApi.join(prefixes.at(-1) ?? root, name),
    ],
    [root],
  );
};

/** macOS spells a home folder under the data volume too; the shorter spelling, when it names the same file. */
const withoutDataVolume = (path: string, { files, platform }: Resolver) => {
  if (platform !== "darwin" || !path.startsWith(`${DARWIN_DATA_VOLUME}/`))
    return path;
  const short = path.slice(DARWIN_DATA_VOLUME.length);
  return sameFile(fileIdentity(short, files), fileIdentity(path, files))
    ? short
    : path;
};

const swapCase = (name: string): string =>
  name.replaceAll(/\p{L}/gu, (character) =>
    character === character.toLowerCase()
      ? character.toUpperCase()
      : character.toLowerCase(),
  );

/**
 * Whether names compare without letter case on the volume of `existing`:
 * never on Linux; on macOS and Windows, true unless the nearest folder
 * with a cased name on that volume is missing under its other case. When
 * nothing tells, it folds: a denial then covers more, never less.
 */
const volumeFoldsCase = (
  existing: string,
  { files, pathApi, platform }: Resolver,
): boolean => {
  if (platform !== "darwin" && platform !== "win32") return false;
  const device = fileIdentity(existing, files)?.dev;
  const probe = prefixesOf(existing, pathApi)
    .reverse()
    .find(
      (prefix) =>
        swapCase(pathApi.basename(prefix)) !== pathApi.basename(prefix),
    );
  if (probe === undefined) return true;
  const identity = fileIdentity(probe, files);
  if (identity === undefined || identity.dev !== device) return true;
  try {
    const swapped = files.stat(
      pathApi.join(pathApi.dirname(probe), swapCase(pathApi.basename(probe))),
    );
    return swapped.dev === identity.dev && swapped.ino === identity.ino;
  } catch (error) {
    return errorCode(error) !== "ENOENT";
  }
};

type Walk = Pick<PathLocation, "linkToNothing" | "tail"> & {
  readonly existing: string;
};

/**
 * What a walk holds between names: the folder reached, the names left, the
 * links followed, and the count of the last names left that the path itself
 * spells rather than a link.
 */
type WalkState = {
  readonly current: string;
  readonly hops: number;
  readonly named: number;
  readonly pending: readonly string[];
};

/** What lies at a path: a link, anything else, nothing, or `undefined` when the Node cannot tell. */
const entryAt = (
  path: string,
  files: ResolverFiles,
): "link" | "missing" | "other" | undefined => {
  try {
    return files.lstat(path).isSymbolicLink() ? "link" : "other";
  } catch (error) {
    return errorCode(error) === "ENOENT" ? "missing" : undefined;
  }
};

const linkTarget = (path: string, files: ResolverFiles): string | undefined => {
  try {
    return files.readlink(path);
  } catch {
    return undefined;
  }
};

/**
 * The names from a missing one on; a `..` among them has no folder to step
 * up from. A missing name a link spells makes that link lead to nothing.
 */
const missingTail = (state: WalkState): undefined | Walk => {
  const tail = state.pending.filter((name) => name !== ".");
  return tail.includes("..")
    ? undefined
    : {
        existing: state.current,
        linkToNothing: state.pending.length > state.named,
        tail,
      };
};

/** The walk after a link: its target's names come before the names left. */
const followLink = (
  state: WalkState,
  link: string,
  resolver: Resolver,
): undefined | Walk => {
  const { files, pathApi } = resolver;
  const target = linkTarget(link, files);
  if (target === undefined || state.hops >= MAXIMUM_LINK_HOPS) return undefined;
  const absolute = absolutePathSpelling(target, pathApi);
  if (absolute === undefined && pathApi.isAbsolute(target)) return undefined;
  return walkFrom(
    {
      current:
        absolute === undefined ? state.current : pathApi.parse(absolute).root,
      hops: state.hops + 1,
      named: state.named,
      pending: [
        ...componentsOf(absolute ?? `${pathApi.sep}${target}`, pathApi),
        ...state.pending,
      ],
    },
    resolver,
  );
};

/**
 * Walks the names left one at a time, expanding each link before the
 * names after it, so `link/..` steps up from where the link leads. A
 * missing name ends the walk; a `..` after it, a loop of links, or any
 * error but a missing name leaves the path unresolved.
 */
const walkFrom = (state: WalkState, resolver: Resolver): undefined | Walk => {
  const { files, pathApi } = resolver;
  const [name, ...rest] = state.pending;
  if (name === undefined)
    return { existing: state.current, linkToNothing: false, tail: [] };
  const after = {
    ...state,
    named: Math.min(state.named, rest.length),
    pending: rest,
  };
  if (name === ".") return walkFrom(after, resolver);
  if (name === "..")
    return walkFrom(
      { ...after, current: pathApi.dirname(state.current) },
      resolver,
    );
  const next = pathApi.join(state.current, name);
  const entry = entryAt(next, files);
  if (entry === undefined) return undefined;
  if (entry === "missing") return missingTail(state);
  return entry === "link"
    ? followLink(after, next, resolver)
    : walkFrom({ ...after, current: next }, resolver);
};

const walk = (path: string, resolver: Resolver): undefined | Walk => {
  const pending = componentsOf(path, resolver.pathApi);
  return walkFrom(
    {
      current: resolver.pathApi.parse(path).root,
      hops: 0,
      named: pending.length,
      pending,
    },
    resolver,
  );
};

/**
 * Where an absolute path lies (see `PathLocation`), or undefined when the
 * resolver cannot tell: a relative path, a loop of links, a `..` below a
 * missing name, or any error but a missing name, such as a folder it may
 * not search.
 */
export const locatePath = (
  path: string,
  options: ResolverPlatform = {},
): PathLocation | undefined => {
  const resolver = resolverOf(options);
  const { files, pathApi } = resolver;
  const absolute = absolutePathSpelling(path, pathApi);
  if (absolute === undefined) return undefined;
  const walked = walk(absolute, resolver);
  if (walked === undefined) return undefined;
  const native = nativeRealpath(walked.existing, files);
  if (native === undefined) return undefined;
  const existing = withoutDataVolume(native, resolver);
  const identities = prefixesOf(existing, pathApi).map((prefix) =>
    fileIdentity(prefix, files),
  );
  if (!identities.every(Predicate.isNotUndefined)) return undefined;
  return {
    existing,
    foldsCase: volumeFoldsCase(existing, resolver),
    identities,
    linkToNothing: walked.linkToNothing,
    tail: walked.tail,
  };
};

/** A location as one path: its existing part, then the names not created yet. */
export const locationPath = (
  location: PathLocation,
  pathApi: PlatformPath = nodePath,
): string => pathApi.join(location.existing, ...location.tail);

/** A name as the volume compares it: Unicode-composed on macOS and Windows, and without case where the volume folds it. */
const comparedName = (
  name: string,
  foldsCase: boolean,
  platform: NodeJS.Platform,
) => {
  if (platform !== "darwin" && platform !== "win32") return name;
  const composed = name.normalize("NFC");
  return foldsCase ? composed.toLowerCase() : composed;
};

/**
 * True when `path` is `root` or lies in it: the root's deepest existing
 * folder is one of the path's folders by identity (another spelling, a
 * bind mount or macOS's data volume included), and the root's missing
 * names follow it in the path, compared as the root's volume compares
 * names.
 */
export const locationWithin = (
  root: PathLocation,
  path: PathLocation,
  options: ResolverPlatform = {},
): boolean => {
  const pathApi = options.path ?? nodePath;
  const platform = options.platform ?? process.platform;
  const anchor = root.identities.at(-1);
  const names = [...componentsOf(path.existing, pathApi), ...path.tail];
  return path.identities.some(
    (identity, depth) =>
      sameFile(identity, anchor) &&
      root.tail.every(
        (name, index) =>
          names[depth + index] !== undefined &&
          comparedName(name, root.foldsCase, platform) ===
            comparedName(names[depth + index] ?? "", root.foldsCase, platform),
      ),
  );
};

/** Whether a tool's path reaches a denial: `clear`, `denied`, or `unresolved` when the Node cannot locate either side. */
export type DenialReach = "clear" | "denied" | "unresolved";

/**
 * A denial on macOS's data volume where that volume spells it too
 * (`/System/Volumes/Data/Users/<user>` for `/Users/<user>`): `/System`,
 * `/System/Volumes` and the volume's own root hold it there. Undefined on
 * other platforms and for a denial the volume does not hold.
 */
const dataVolumeSpelling = (
  denial: PathLocation,
  resolver: Resolver,
): PathLocation | undefined => {
  const { files, pathApi, platform } = resolver;
  if (platform !== "darwin") return undefined;
  const existing = `${DARWIN_DATA_VOLUME}${denial.existing}`;
  const identities = prefixesOf(existing, pathApi).map((prefix) =>
    fileIdentity(prefix, files),
  );
  return identities.every(Predicate.isNotUndefined) &&
    sameFile(identities.at(-1), denial.identities.at(-1))
    ? { ...denial, existing, identities }
    : undefined;
};

/**
 * Whether a path, or where a caller located it, lies in one of `denials`
 * or holds one (a search from it would reach it), each denial in every
 * spelling that names it. It locates every denial again at each call, so
 * one created after the launch counts as soon as it exists.
 */
export const reachesDenial = (
  path: PathLocation | string,
  denials: readonly string[],
  options: ResolverPlatform = {},
): DenialReach => {
  if (denials.length === 0) return "clear";
  const target = typeof path === "string" ? locatePath(path, options) : path;
  if (target === undefined) return "unresolved";
  const located = denials.map((denial) => locatePath(denial, options));
  if (!located.every(Predicate.isNotUndefined)) return "unresolved";
  const resolver = resolverOf(options);
  return located
    .flatMap((denial) => {
      const long = dataVolumeSpelling(denial, resolver);
      return long === undefined ? [denial] : [denial, long];
    })
    .some(
      (denial) =>
        locationWithin(denial, target, options) ||
        locationWithin(target, denial, options),
    )
    ? "denied"
    : "clear";
};

const refused = (message: string): NodeRuntimeError =>
  makeNodeRuntimeError("configuration_invalid", message);

const unresolved = () =>
  refused(
    "The Node cannot tell where one of its private folders lies: a link or a folder on its path cannot be resolved.",
  );

/** Where a path lies, as one path; fails closed when the resolver cannot tell (see `locatePath`). */
export const resolvedLocation = (
  path: string,
): Effect.Effect<string, NodeRuntimeError> =>
  Effect.suspend(() => {
    const location = locatePath(path);
    return location === undefined
      ? Effect.fail(unresolved())
      : Effect.succeed(locationPath(location));
  });

/** Each path as named and where it lies, without repeats; fails closed when the Node cannot locate one. */
export const denialSpellings = (
  paths: readonly string[],
): Effect.Effect<readonly string[], NodeRuntimeError> =>
  Effect.forEach(paths, (path) =>
    resolvedLocation(path).pipe(Effect.map((real) => [path, real])),
  ).pipe(Effect.map((pairs) => [...new Set(pairs.flat())]));

/**
 * The shared temporary folder where it lies: `/tmp` may itself be a link
 * or a bind mount. Fails closed when it does not resolve to an existing
 * folder.
 */
export const temporaryRootLocation = (
  options: ResolverPlatform = {},
): Effect.Effect<string, NodeRuntimeError> =>
  Effect.suspend(() => {
    const location = locatePath("/tmp", options);
    return location === undefined || location.tail.length > 0
      ? Effect.fail(unresolved())
      : Effect.succeed(location.existing);
  });

/** What a worker launch must keep apart: the Node's private folders and the folders the worker gets. */
export type WorkerFolders = {
  /** The Node's other private paths a worker never reads, such as its runtime folder. */
  readonly denials: readonly string[];
  /** The worktree and the start folder the worker opens in. */
  readonly folders: readonly string[];
  /** The Node's state folder. */
  readonly stateRoot: string;
};

/** A worker folder where it lies, with the identity it had when the Node checked it. */
export type CheckedFolder = {
  readonly identity: FileIdentity;
  readonly path: string;
};

const NOT_A_FOLDER =
  "A worker's worktree or start folder must be an existing folder the Node can resolve.";

const checkedFolder = (path: string): CheckedFolder | undefined => {
  const location = locatePath(path);
  if (location === undefined || location.tail.length > 0) return undefined;
  try {
    const info = statSync(location.existing, { bigint: true });
    return info.isDirectory()
      ? {
          identity: { dev: info.dev, ino: info.ino },
          path: location.existing,
        }
      : undefined;
  } catch {
    return undefined;
  }
};

const checkFolders = (
  input: WorkerFolders,
): NodeRuntimeError | readonly CheckedFolder[] => {
  if (absolutePathSpelling(input.stateRoot) === undefined)
    return refused("The Node's state folder is not an absolute path.");
  const folders = input.folders.map(checkedFolder);
  if (!folders.every(Predicate.isNotUndefined)) return refused(NOT_A_FOLDER);
  const denials = [input.stateRoot, ...input.denials].map((denial) =>
    locatePath(denial),
  );
  if (!denials.every(Predicate.isNotUndefined)) return unresolved();
  const located = folders.map((folder) => locatePath(folder.path));
  if (!located.every(Predicate.isNotUndefined)) return refused(NOT_A_FOLDER);
  return located.some((folder) =>
    denials.some((denial) => locationWithin(denial, folder)),
  )
    ? refused(
        "A worker's worktree or start folder cannot be one of the Node's private folders or lie in one.",
      )
    : folders;
};

/**
 * Refuses a worker launch whose state folder is not an absolute path,
 * whose worktree or start folder is not an existing folder the Node can
 * resolve, whose private folders it cannot locate, or whose worktree or
 * start folder is one of the Node's private folders or lies in one: the
 * worker's grants on its own folders would reopen the denial. Succeeds
 * with each folder where it lies, in the order given.
 */
export const requireWorkerOutsideDenials = (
  input: WorkerFolders,
): Effect.Effect<readonly CheckedFolder[], NodeRuntimeError> =>
  Effect.suspend(() => {
    const checked = checkFolders(input);
    return "code" in checked ? Effect.fail(checked) : Effect.succeed(checked);
  });

/**
 * The same check again right before a spawn, after the Node made its
 * per-Session folders: it also refuses when a folder now lies elsewhere
 * or is another folder than the one checked before.
 */
export const requireFoldersUnchanged = (
  input: WorkerFolders,
  before: readonly CheckedFolder[],
): Effect.Effect<void, NodeRuntimeError> =>
  requireWorkerOutsideDenials(input).pipe(
    Effect.flatMap((now) =>
      now.length === before.length &&
      now.every(
        (folder, index) =>
          folder.path === before[index]?.path &&
          sameFile(folder.identity, before[index]?.identity),
      )
        ? Effect.void
        : Effect.fail(
            refused(
              "A worker's worktree or start folder changed after the Node checked it.",
            ),
          ),
    ),
  );
