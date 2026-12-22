import { gunzipSync } from "node:zlib";

import { Effect } from "effect";

import type { RemoteInstallError } from "../../install/index.js";

import {
  type ArchiveEntry,
  type ArchiveLimits,
  DEFAULT_LIMITS,
  NON_ASCII,
  refuse,
  safeSegment,
  walk,
} from "./entries.js";

type Tree = Map<string, Tree>;

/** The directory segments an entry needs: its own path for a directory, its parents for a file. */
const directorySegments = (entry: ArchiveEntry): readonly string[] => {
  const segments = entry.path === "" ? [] : entry.path.split("/");
  return entry.directory ? segments : segments.slice(0, -1);
};

/** Adds a directory path to the tree and counts the directories that are new. */
const addDirectories = (tree: Tree, segments: readonly string[]): number =>
  segments.reduce(
    (walked, segment) => {
      const known = walked.node.get(segment);
      if (known !== undefined) return { ...walked, node: known };
      const made: Tree = new Map();
      walked.node.set(segment, made);
      return { created: walked.created + 1, node: made };
    },
    { created: 0, node: tree },
  ).created;

/**
 * Entries and the parent directories they imply together stay within the
 * entry limit. The count grows entry by entry and stops at the first entry
 * that passes the limit, without listing every prefix first.
 */
const withinBudget = (
  entries: readonly ArchiveEntry[],
  limits: ArchiveLimits,
) => {
  const tree: Tree = new Map();
  const used = { count: 0 };
  const exceeded = entries.some((entry) => {
    used.count +=
      addDirectories(tree, directorySegments(entry)) +
      (entry.directory ? 0 : 1);
    return used.count > limits.maximumEntries;
  });
  return exceeded
    ? Effect.fail(refuse("The archive holds too many entries."))
    : Effect.succeed(entries);
};

/** Whether every byte of a name is ASCII, so no disk folds two names into one by a rule this check cannot know. */
const isAscii = (text: string): boolean =>
  !Buffer.from(text, "utf8").some((byte) => byte >= NON_ASCII);

/** An ASCII path as a case-insensitive disk reads it; the ASCII rule keeps out every other letter. */
const folded = (path: string): string => path.toLowerCase();

/** The folders above a path, outermost first, the package root left out. */
const ancestorsOf = (path: string): readonly string[] =>
  path
    .split("/")
    .slice(0, -1)
    .map((_, index, parents) => parents.slice(0, index + 1).join("/"));

/**
 * The path a link names below `package/`, or undefined when the link breaks
 * the rule. Each clause stops one way out:
 * - a link at the package root has no folder to resolve from, and writing it
 *   would replace the staging directory itself;
 * - a target made of `..` alone names a folder above the link, a loop for
 *   anything that walks the tree;
 * - a `..` after a name, an absolute path, an empty, `.` or unsafe segment
 *   could climb or name something this check cannot see, so a target holds
 *   leading `..` segments followed by safe names, and nothing else;
 * - more `..` than folders above the link would leave `package/`, and the
 *   target would name a file outside the staging directory.
 * The caller refuses a target that names a folder above the link.
 */
export const linkTarget = (
  entry: ArchiveEntry,
  link: string,
): string | undefined => {
  const segments = link.split("/");
  const climbs = segments.findIndex((segment) => segment !== "..");
  const folder = entry.path.split("/").slice(0, -1);
  const names = segments.slice(climbs);
  return entry.path === "" ||
    climbs === -1 ||
    climbs > folder.length ||
    !names.every(safeSegment)
    ? undefined
    : [...folder.slice(0, folder.length - climbs), ...names].join("/");
};

/**
 * What is wrong with the links of an archive read with the link rule on, or
 * undefined. A link is safe because the archive holds nothing that could turn
 * it into a way out, so each check stops one way to plant a file through it:
 * - more links than the limit bounds the work and the tree;
 * - a name with a byte outside ASCII could fold into another name on a disk
 *   that folds case or Unicode form, by rules this check cannot know;
 * - a path held twice lets a later entry replace an earlier one that passed;
 * - an entry below a link would land through the link, wherever the link
 *   points; the names compare folded for ASCII case, so a case-insensitive
 *   disk cannot reach a link by another spelling of its name;
 * - a link to anything but a file or folder the archive holds, or to another
 *   link, would name a place the checks above never looked at, and a chain of
 *   links could carry a path out of the tree. With no entry below a link, the
 *   `..` of a target resolves the same on disk as in this check;
 * - a link to a folder that holds it makes a loop for anything that walks
 *   the tree (`problemWithTargets`).
 * `unpackArchive` checks on disk too, before each link, that no link is on
 * the way.
 */
const problemWithLinks = (
  entries: readonly ArchiveEntry[],
  maximumLinks: number,
): string | undefined => {
  const held = new Map(entries.map((entry) => [entry.path, entry]));
  const links = entries.flatMap((entry) =>
    entry.link === undefined ? [] : [{ entry, link: entry.link }],
  );
  const linked = new Set(links.map(({ entry }) => folded(entry.path)));
  if (
    !entries.every(({ link, path }) => isAscii(path) && isAscii(link ?? ""))
  ) {
    return "An archive that holds links may name its paths and link targets in ASCII alone.";
  }
  if (held.size !== entries.length) return "The archive holds a path twice.";
  if (links.length > maximumLinks) return "The archive holds too many links.";
  if (
    entries.some(({ path }) =>
      ancestorsOf(path).some((parent) => linked.has(folded(parent))),
    )
  ) {
    return "An archive path passes through a link.";
  }
  return problemWithTargets(links, held);
};

/** What is wrong with the targets of the links, as `problemWithLinks` lists it, or undefined. */
const problemWithTargets = (
  links: readonly { readonly entry: ArchiveEntry; readonly link: string }[],
  held: ReadonlyMap<string, ArchiveEntry>,
): string | undefined => {
  const targets = links.map(({ entry, link }) => ({
    entry,
    target: linkTarget(entry, link),
  }));
  if (
    !targets.every(({ target }) => {
      const named = target === undefined ? undefined : held.get(target);
      return named !== undefined && named.link === undefined;
    })
  ) {
    return "An archive link leaves the package or names no file or folder the archive holds.";
  }
  return targets.some(
    ({ entry, target }) =>
      target !== undefined &&
      ancestorsOf(entry.path).some(
        (parent) => folded(parent) === folded(target),
      ),
  )
    ? "An archive link names a folder that holds it."
    : undefined;
};

/** Fails the archive when its links break the rule; passes the entries when the rule is off. */
const withLinksChecked = (
  entries: readonly ArchiveEntry[],
  limits: ArchiveLimits,
) => {
  const problem =
    limits.maximumLinks === undefined
      ? undefined
      : problemWithLinks(entries, limits.maximumLinks);
  return problem === undefined
    ? Effect.succeed(entries)
    : Effect.fail(refuse(problem));
};

/**
 * Inflates the gzip bytes, failing before the expanded size passes the
 * limit, and reads the tar entries. Anything but a regular file or a
 * directory below `package/` fails the whole archive, and so does one whose
 * entries plus implied parent directories pass the entry limit. With
 * `maximumLinks` set, symbolic links pass under the rule of `problemWithLinks`.
 */
export const readArchive = (
  compressed: Uint8Array,
  limits: ArchiveLimits = DEFAULT_LIMITS,
): Effect.Effect<readonly ArchiveEntry[], RemoteInstallError> =>
  Effect.try({
    catch: () => refuse("The archive is not a gzip file or expands too far."),
    try: () => gunzipSync(compressed, { maxOutputLength: limits.maximumBytes }),
  }).pipe(
    Effect.flatMap((tar) =>
      walk(tar, { done: false, entries: [], headers: 0, offset: 0 }, limits),
    ),
    Effect.flatMap((entries) => withinBudget(entries, limits)),
    Effect.flatMap((entries) => withLinksChecked(entries, limits)),
  );
