import nodePath, { type PlatformPath } from "node:path";

import { Predicate } from "effect";

import {
  absolutePathSpelling,
  type FileIdentity,
  fileIdentity,
  nativeRealpath,
  type Resolver,
  type ResolverFiles,
  resolverOf,
  type ResolverPlatform,
  sameFile,
} from "./resolver-host.js";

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

/** More links than Linux follows in one path (`MAXSYMLINKS`) is a loop. */
const MAXIMUM_LINK_HOPS = 40;

/** The prefix of macOS's data volume, which `realpath` keeps when a caller spells it. */
const DARWIN_DATA_VOLUME = "/System/Volumes/Data";

const errorCode = (error: unknown): unknown =>
  Predicate.hasProperty(error, "code") ? error.code : undefined;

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

/**
 * A denial on macOS's data volume where that volume spells it too
 * (`/System/Volumes/Data/Users/<user>` for `/Users/<user>`): `/System`,
 * `/System/Volumes` and the volume's own root hold it there. Undefined on
 * other platforms and for a denial the volume does not hold.
 */
export const dataVolumeSpelling = (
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
