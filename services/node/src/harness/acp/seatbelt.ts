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

/** What a profile parameter can hold: an absolute, normalized path on one line. */
const usable = (path: string): boolean =>
  isAbsolute(path) &&
  posix.normalize(path) === path &&
  path !== "/" &&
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
  return yield* real(fs, resolve(gitDirectory, named), what);
});

/** The worktree, its Git directory and common directory, each real and once. */
const rootsOf = Effect.fn("Acp.seatbeltRoots")(function* (
  fs: FileSystem.FileSystem,
  workingDirectory: string,
) {
  const worktree = yield* real(fs, workingDirectory, "worktree");
  if (!(yield* exists(fs, join(worktree, ".git"), "Git directory")))
    return [worktree];
  const gitDirectory = yield* gitDirectoryOf(fs, worktree);
  const common = yield* commonDirectoryOf(fs, gitDirectory);
  return [...new Set([worktree, gitDirectory, common])];
});

/** Every ancestor folder of `path`, nearest first, without `/`. */
const ancestorsOf = (path: string): readonly string[] =>
  dirname(dirname(path)) === dirname(path)
    ? []
    : [dirname(path), ...ancestorsOf(dirname(path))];

/** A denial's real path; a missing leaf under a real parent keeps its name. */
const realDenial = (fs: FileSystem.FileSystem, path: string) =>
  fs.realPath(path).pipe(
    Effect.catch(() =>
      fs
        .realPath(dirname(path))
        .pipe(Effect.map((parent) => join(parent, basename(path)))),
    ),
    Effect.catch(() => Effect.succeed(path)),
  );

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
  const groups = {
    ancestors: numbered(
      "ANCESTOR",
      [...new Set(roots.flatMap(ancestorsOf))].filter(
        (path) => !roots.includes(path),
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
      ...rule("file-write*", "subpath", groups.roots),
      ...rule("file-write*", "literal", groups.ancestors),
      ...rule("file-read* file-write*", "subpath", groups.denials),
    ].join("\n"),
  };
};

/**
 * The macOS Seatbelt profile of an ACP reading Session (ACP-2): the kernel
 * refuses every write beneath the worktree, its Git directory and common
 * directory, every write to one of their ancestors (so no rename moves them
 * out from under the rule), and every read or write of the read denials.
 * Every path travels as a parameter, never as profile text. Any root it
 * cannot resolve fails the launch.
 */
export const acpDarwinSeatbelt = Effect.fn("Acp.darwinSeatbelt")(function* (
  fs: FileSystem.FileSystem,
  workingDirectory: string,
  readDenials: readonly string[],
): Effect.fn.Return<DarwinSeatbelt, NodeRuntimeError> {
  const roots = yield* rootsOf(fs, workingDirectory);
  const denials = [
    ...new Set(yield* Effect.forEach(readDenials, (p) => realDenial(fs, p))),
  ];
  return denials.every(usable)
    ? render(roots, denials)
    : yield* Effect.fail(unresolved("read denials"));
});
