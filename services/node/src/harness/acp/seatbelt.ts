import { basename, dirname, isAbsolute, join, posix, resolve } from "node:path";

import { Effect, type FileSystem } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import type { ProcessResourceLaunchRequest } from "../../runtime/process/resource/index.js";

type DarwinSeatbelt = NonNullable<
  ProcessResourceLaunchRequest["darwinSeatbelt"]
>;

const unresolved = (what: string): NodeRuntimeError =>
  makeNodeRuntimeError(
    "path_invalid",
    `The ${what} of an ACP reading Session could not be resolved for its macOS sandbox, so Maia does not start it.`,
  );

/** What a profile parameter can hold: an absolute, normalized path on one line, not `/`. */
const usable = (path: string): boolean =>
  isAbsolute(path) &&
  posix.normalize(path) === path &&
  !path.endsWith("/") &&
  !/[\0\n]/u.test(path);

/** The path with every symbolic link resolved, as Seatbelt matches it. */
const real = (fs: FileSystem.FileSystem, path: string, what: string) =>
  fs.realPath(path).pipe(
    Effect.mapError(() => unresolved(what)),
    Effect.flatMap((found) =>
      usable(found) ? Effect.succeed(found) : Effect.fail(unresolved(what)),
    ),
  );

const text = (fs: FileSystem.FileSystem, path: string, what: string) =>
  fs.readFileString(path).pipe(Effect.mapError(() => unresolved(what)));

const exists = (fs: FileSystem.FileSystem, path: string, what: string) =>
  fs.exists(path).pipe(Effect.mapError(() => unresolved(what)));

/** The real Git directory: `.git` itself, or the `gitdir:` its file names. */
const gitDirectoryOf = Effect.fn("Acp.seatbeltGitDirectory")(function* (
  fs: FileSystem.FileSystem,
  worktree: string,
) {
  const dotGit = join(worktree, ".git");
  const what = "Git directory";
  const info = yield* fs
    .stat(dotGit)
    .pipe(Effect.mapError(() => unresolved(what)));
  const pointer =
    info.type === "Directory"
      ? ".git"
      : /^gitdir: (.+)$/mu.exec(yield* text(fs, dotGit, what))?.[1]?.trim();
  if (pointer === undefined || pointer === "")
    return yield* Effect.fail(unresolved(what));
  return yield* real(fs, resolve(worktree, pointer), what);
});

/** The real common directory a linked worktree's `commondir` names, else the Git directory. */
const commonDirectoryOf = Effect.fn("Acp.seatbeltCommonDirectory")(function* (
  fs: FileSystem.FileSystem,
  gitDirectory: string,
) {
  const what = "Git common directory";
  const file = join(gitDirectory, "commondir");
  if (!(yield* exists(fs, file, what))) return gitDirectory;
  const named = (yield* text(fs, file, what)).trim();
  if (named === "") return yield* Effect.fail(unresolved(what));
  return yield* real(fs, resolve(gitDirectory, named), what);
});

/** Whether `.git` is there, counting a dangling symbolic link. */
const hasGit = (fs: FileSystem.FileSystem, dotGit: string) =>
  fs.readLink(dotGit).pipe(
    Effect.as(true),
    Effect.catch(() => exists(fs, dotGit, "Git directory")),
  );

/** The worktree, its Git directory and common directory, each real and once. */
const rootsOf = Effect.fn("Acp.seatbeltRoots")(function* (
  fs: FileSystem.FileSystem,
  workingDirectory: string,
) {
  const worktree = yield* real(fs, workingDirectory, "worktree");
  if (!(yield* hasGit(fs, join(worktree, ".git")))) return [worktree];
  const gitDirectory = yield* gitDirectoryOf(fs, worktree);
  const common = yield* commonDirectoryOf(fs, gitDirectory);
  return [...new Set([worktree, gitDirectory, common])];
});

/** Every ancestor folder of `path`, nearest first, without `/`. */
const ancestorsOf = (path: string): readonly string[] =>
  dirname(dirname(path)) === dirname(path)
    ? []
    : [dirname(path), ...ancestorsOf(dirname(path))];

/** A denial's real path: its deepest existing ancestor resolved, the missing rest kept. */
const realDenial = (
  fs: FileSystem.FileSystem,
  path: string,
): Effect.Effect<string> =>
  fs
    .realPath(path)
    .pipe(
      Effect.catch(() =>
        dirname(path) === path
          ? Effect.succeed(path)
          : realDenial(fs, dirname(path)).pipe(
              Effect.map((parent) => join(parent, basename(path))),
            ),
      ),
    );

/** SQLite keeps a database's recent writes beside it, so a denial covers those files too. */
const withSidecars = (path: string): readonly string[] =>
  path.endsWith(".sqlite")
    ? [path, `${path}-wal`, `${path}-shm`, `${path}-journal`]
    : [path];

/** Whether `path` is one of `paths` or lies beneath one. */
const coveredBy = (paths: readonly string[]) => (path: string) =>
  paths.some((p) => path === p || path.startsWith(`${p}/`));

const numbered = (prefix: string, paths: readonly string[]) =>
  paths.map((path, index) => [`${prefix}_${String(index)}`, path] as const);

/** One `deny` rule over every parameter it names, or none for no parameter. */
const rule = (
  operations: string,
  filter: "literal" | "subpath",
  parameters: readonly (readonly [string, string])[],
): readonly string[] =>
  parameters.length === 0
    ? []
    : [
        `(deny ${operations}`,
        ...parameters.map(([key]) => `  (${filter} (param "${key}"))`),
        ")",
      ];

/** The profile text, which names parameters alone, and their paths. */
const render = (
  roots: readonly string[],
  denials: readonly string[],
): DarwinSeatbelt => {
  const named = [...roots, ...denials];
  const groups = {
    ancestors: numbered(
      "ANCESTOR",
      [...new Set(named.flatMap(ancestorsOf))].filter(
        (path) => !coveredBy(named)(path),
      ),
    ),
    denials: numbered("DENY", denials),
    roots: numbered("ROOT", roots),
  };
  return {
    parameters: Object.fromEntries([
      ...groups.roots,
      ...groups.ancestors,
      ...groups.denials,
    ]),
    profile: [
      "(version 1)",
      "(allow default)",
      ...rule("file-write* file-link", "subpath", groups.roots),
      ...rule("file-write*", "literal", groups.ancestors),
      ...rule("file*", "subpath", groups.denials),
    ].join("\n"),
  };
};

/**
 * The macOS Seatbelt profile of an ACP reading Session (ACP-2): the kernel
 * refuses every write or hard link beneath the worktree, its Git directory
 * and common directory, every file operation on the read denials (and a
 * SQLite denial's sidecar files), and every write to an ancestor of any of
 * them, so no rename moves one out from under its rule. Every path travels
 * as a parameter, never as profile text. Any root it cannot resolve fails
 * the launch.
 */
export const acpDarwinSeatbelt = Effect.fn("Acp.darwinSeatbelt")(function* (
  fs: FileSystem.FileSystem,
  workingDirectory: string,
  readDenials: readonly string[],
): Effect.fn.Return<DarwinSeatbelt, NodeRuntimeError> {
  const roots = yield* rootsOf(fs, workingDirectory);
  const denials = [
    ...new Set(
      yield* Effect.forEach(readDenials.flatMap(withSidecars), (p) =>
        realDenial(fs, p),
      ),
    ),
  ];
  return denials.every(usable)
    ? render(roots, denials)
    : yield* Effect.fail(unresolved("read denials"));
});
