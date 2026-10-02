import { dirname, isAbsolute, join, resolve } from "node:path";

import { Effect, type FileSystem, Option } from "effect";

/** Where a native session ran: its Git repository, or nothing left there. */
export type SessionLocation = {
  /** The directory with symbolic links resolved, when it still exists. */
  readonly directory?: string;
  readonly orphaned: boolean;
  readonly repository?: {
    readonly branch?: string;
    readonly gitCommonDirectory: string;
    readonly rootPath: string;
  };
};

const MAXIMUM_DEPTH = 64;
const MAXIMUM_GIT_FILE_BYTES = 4096;

const optional = <TValue, TError>(
  effect: Effect.Effect<TValue, TError>,
): Effect.Effect<Option.Option<TValue>> =>
  effect.pipe(Effect.map(Option.some), Effect.orElseSucceed(Option.none));

const readSmallFile = (fileSystem: FileSystem.FileSystem, path: string) =>
  optional(
    Effect.gen(function* () {
      const info = yield* fileSystem.stat(path);
      if (info.type !== "File" || Number(info.size) > MAXIMUM_GIT_FILE_BYTES)
        return yield* Effect.fail("too-large" as const);
      return yield* fileSystem.readFileString(path);
    }),
  );

/** `gitdir: <path>` in a linked worktree's `.git` file. */
const linkedGitDirectory = (text: string, base: string): string | undefined => {
  const match = /^gitdir: (.+)$/mu.exec(text);
  const path = match?.[1]?.trim();
  if (path === undefined || path.length === 0) return undefined;
  return isAbsolute(path) ? path : resolve(base, path);
};

const branchOf = (head: string): string | undefined => {
  const match = /^ref: refs\/heads\/(.+)$/u.exec(head.trim());
  const branch = match?.[1];
  return branch === undefined || branch.length > 256 ? undefined : branch;
};

const gitDirectoryAt = Effect.fn("Discovery.gitDirectoryAt")(function* (
  fileSystem: FileSystem.FileSystem,
  directory: string,
) {
  const dotGit = join(directory, ".git");
  const info = yield* optional(fileSystem.stat(dotGit));
  if (Option.isNone(info)) return;
  if (info.value.type === "Directory") return dotGit;
  if (info.value.type !== "File") return;
  const text = yield* readSmallFile(fileSystem, dotGit);
  return Option.isNone(text)
    ? undefined
    : linkedGitDirectory(text.value, directory);
});

const describeRepository = Effect.fn("Discovery.describeRepository")(function* (
  fileSystem: FileSystem.FileSystem,
  rootPath: string,
  gitDirectory: string,
) {
  const common = yield* readSmallFile(
    fileSystem,
    join(gitDirectory, "commondir"),
  );
  const commonPath = Option.isNone(common)
    ? gitDirectory
    : resolve(gitDirectory, common.value.trim());
  const real = yield* optional(fileSystem.realPath(commonPath));
  if (Option.isNone(real)) return;
  const head = yield* readSmallFile(fileSystem, join(gitDirectory, "HEAD"));
  const branch = Option.isNone(head) ? undefined : branchOf(head.value);
  return {
    ...(branch === undefined ? {} : { branch }),
    gitCommonDirectory: real.value,
    rootPath,
  };
});

const climb = (
  fileSystem: FileSystem.FileSystem,
  directory: string,
  depth: number,
): Effect.Effect<SessionLocation> =>
  Effect.gen(function* () {
    const gitDirectory = yield* gitDirectoryAt(fileSystem, directory);
    if (gitDirectory !== undefined) {
      const repository = yield* describeRepository(
        fileSystem,
        directory,
        gitDirectory,
      );
      return repository === undefined
        ? { orphaned: false }
        : { orphaned: false, repository };
    }
    const parent = dirname(directory);
    return parent === directory || depth + 1 >= MAXIMUM_DEPTH
      ? { orphaned: false }
      : yield* climb(fileSystem, parent, depth + 1);
  });

/**
 * Finds the repository that contains a directory by reading `.git`,
 * `commondir` and `HEAD`, and nothing else: no Git process, no configuration,
 * no hooks.
 * Linked worktrees resolve to their main repository's common directory.
 */
export const locateSession = (
  fileSystem: FileSystem.FileSystem,
  cwd: string,
): Effect.Effect<SessionLocation> =>
  optional(fileSystem.realPath(cwd)).pipe(
    Effect.flatMap((real) =>
      Option.isNone(real)
        ? Effect.succeed<SessionLocation>({ orphaned: true })
        : climb(fileSystem, real.value, 0).pipe(
            Effect.map((location): SessionLocation => ({
              ...location,
              directory: real.value,
            })),
          ),
    ),
  );

/** Locates each distinct directory once per scan. */
export const makeSessionLocator = (fileSystem: FileSystem.FileSystem) => {
  const known = new Map<string, SessionLocation>();
  return (cwd: string): Effect.Effect<SessionLocation> =>
    Effect.suspend(() => {
      const cached = known.get(cwd);
      if (cached !== undefined) return Effect.succeed(cached);
      return locateSession(fileSystem, cwd).pipe(
        Effect.tap((location) =>
          Effect.sync(() => {
            known.set(cwd, location);
          }),
        ),
      );
    });
};
