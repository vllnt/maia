import { createHash } from "node:crypto";
import { dirname, join, relative, resolve, sep } from "node:path";

import { Effect, type FileSystem } from "effect";

import type { NodeRuntimeError } from "../../../../errors/index.js";

import {
  dependencyNames,
  EXECUTABLE_FILE,
  fail,
  insideDirectory,
  inspectNode,
  readManifest,
  skillsPackageLimits,
} from "./skills-package-inspect.js";

/** Regular files and directories; a link inside a package fails the check. */
const listFiles = (
  walk: Walk,
  root: string,
  folder = root,
): Effect.Effect<string[], unknown> =>
  walk.fs.readDirectory(folder).pipe(
    Effect.flatMap((names) => {
      walk.closure.entries += names.length;
      return walk.closure.entries > skillsPackageLimits.maximumEntries
        ? fail
        : Effect.forEach(names, (name) => {
            const path = join(folder, name);
            if (name === "node_modules" && folder === root) {
              return Effect.succeed<string[]>([]);
            }
            return inspectNode(path).pipe(
              Effect.flatMap(({ kind }) =>
                kind === "directory"
                  ? listFiles(walk, root, path)
                  : Effect.succeed([path]),
              ),
            );
          });
    }),
    Effect.map((lists) => lists.flat()),
  );

/** The path where the check met a declared dependency, and the real folder it names. */
export type Found = { readonly link: string; readonly root: string };

/** A lookup from `from` that never climbs above `top`, the trusted folder that holds the dependent package. */
type Lookup = { readonly from: string; readonly top: string };

/** A declared dependency, found as Node finds it: up the real path, within the lookup's bound. */
export const dependencyRoot = (
  fs: FileSystem.FileSystem,
  { from, top }: Lookup,
  name: string,
): Effect.Effect<Found, NodeRuntimeError> => {
  const link = join(from, "node_modules", name);
  return fs.realPath(link).pipe(
    Effect.map((root) => ({ link, root })),
    Effect.catch(() =>
      insideDirectory(top, from)
        ? dependencyRoot(fs, { from: dirname(from), top }, name)
        : fail,
    ),
  );
};

type Closure = {
  entries: number;
  readonly hash: ReturnType<typeof createHash>;
  readonly seen: Set<string>;
  total: number;
};

export type Walk = {
  readonly closure: Closure;
  readonly fs: FileSystem.FileSystem;
  readonly trust: Trust;
};

/**
 * The folders the check trusts: the Node's own install, and, when the Node
 * sits in a pnpm 11 global virtual store, that store's `links` folder.
 */
export type Trust = { readonly links?: string; readonly prefix: string };

/** pnpm's folder name for a store entry's content hash. */
const STORE_HASH = /^[0-9a-f]+$/u;

/** A package as its dependent declares it and as its manifest names its version. */
type StorePackage = { readonly name: string; readonly version: unknown };

/**
 * The store folder of `name@version`, or nothing when `root` is not that
 * package's own folder: `links/<scope or @>/<name>/<version>/<hash>/node_modules/<name>`.
 */
export const storeFolder = (
  links: string,
  root: string,
  { name, version }: StorePackage,
): string | undefined => {
  const parts = relative(links, root).split(sep);
  const hash = parts[3] ?? "";
  const expected = [
    ...(name.startsWith("@") ? name.split("/") : ["@", name]),
    String(version),
    hash,
    "node_modules",
    ...name.split("/"),
  ];
  return typeof version === "string" &&
    STORE_HASH.test(hash) &&
    parts.length === expected.length &&
    parts.every((part, index) => part === expected[index])
    ? join(links, ...parts.slice(0, 4))
    : undefined;
};

/** Every folder from `folder` up to `top`, both included, is a safe directory. */
const safeFolders = (
  folder: string,
  top: string,
): Effect.Effect<void, NodeRuntimeError> =>
  inspectNode(folder, "directory").pipe(
    Effect.flatMap(() => {
      if (folder === top) return Effect.void;
      return insideDirectory(top, folder)
        ? safeFolders(dirname(folder), top)
        : fail;
    }),
  );

/**
 * The trusted folder that holds a package the check reached through `link`:
 * the Node's install when the package sits inside it, or else the package's
 * own store folder. A store folder counts for the declared name at its own
 * version alone, through one link from a trusted folder straight to it, with
 * every folder up to the store's `links` folder safe.
 */
export const trustedFolder = (
  walk: Pick<Walk, "fs" | "trust">,
  { link, root }: Found,
  name: string,
) =>
  Effect.gen(function* () {
    const { fs, trust } = walk;
    if (insideDirectory(trust.prefix, root)) return trust.prefix;
    if (trust.links === undefined) return yield* fail;
    yield* safeFolders(dirname(link), trust.links);
    yield* safeFolders(root, trust.links);
    if (resolve(dirname(link), yield* fs.readLink(link)) !== root) {
      return yield* fail;
    }
    const manifest = yield* readManifest(fs, root);
    const folder =
      manifest.name === name
        ? storeFolder(trust.links, root, { name, version: manifest.version })
        : undefined;
    return folder ?? (yield* fail);
  });

const addFile = (walk: Walk, root: string, path: string) =>
  Effect.gen(function* () {
    const { closure, fs } = walk;
    const { size } = yield* inspectNode(path, "file");
    closure.total += Number(size);
    if (
      size > BigInt(skillsPackageLimits.maximumFileBytes) ||
      closure.total > skillsPackageLimits.maximumTotalBytes
    ) {
      return yield* fail;
    }
    const bytes = yield* fs.readFile(path);
    closure.hash.update(
      `${relative(root, path)}\0${String(bytes.byteLength)}\0`,
    );
    closure.hash.update(createHash("sha256").update(bytes).digest());
    return path;
  });

/** Hashes the code files of one package folder, in path order. */
const addOwnFiles = (walk: Walk, root: string) =>
  listFiles(walk, root).pipe(
    Effect.flatMap((paths) =>
      Effect.forEach(
        paths.toSorted().filter((path) => EXECUTABLE_FILE.test(path)),
        (path) => addFile(walk, root, path),
      ),
    ),
  );

const enterPackage = (walk: Walk, root: string) =>
  Effect.gen(function* () {
    const { closure, fs } = walk;
    closure.seen.add(root);
    yield* inspectNode(root, "directory");
    const manifest = yield* readManifest(fs, root);
    closure.hash.update(
      `${String(manifest.name)}@${String(manifest.version)}\0`,
    );
    return manifest;
  });

/** One package of the closure; `top` is the trusted folder that holds it. */
export const addPackage = (
  walk: Walk,
  root: string,
  top: string,
): Effect.Effect<string[], unknown> =>
  Effect.gen(function* () {
    if (walk.closure.seen.has(root)) return [];
    const manifest = yield* enterPackage(walk, root);
    const own = yield* addOwnFiles(walk, root);
    const dependencies = yield* Effect.forEach(
      dependencyNames(manifest),
      (name) =>
        dependencyRoot(walk.fs, { from: root, top }, name).pipe(
          Effect.flatMap((found) =>
            trustedFolder(walk, found, name).pipe(
              Effect.flatMap((folder) => addPackage(walk, found.root, folder)),
            ),
          ),
        ),
    );
    return [...own, ...dependencies.flat()];
  });
