import { join } from "node:path";

import { Context, Duration, Effect, Fiber, Option } from "effect";

import { openOwnedDirectory } from "./inspector.js";

/** A folder's device and inode as the Node recorded them. */
export type RecordedIdentity = {
  readonly device: bigint;
  readonly inode: bigint;
};

/** A live Session worktree of a registered repository, as the Node recorded it. */
export type RecordedWorktree = {
  readonly checkoutId: string;
  readonly gitCommonDirectory: string;
  readonly gitCommonIdentity: RecordedIdentity;
  readonly gitDirectory: string;
  readonly gitDirectoryIdentity: RecordedIdentity;
  readonly lifecycleState: "moved" | "ready";
  readonly rootIdentity: RecordedIdentity;
  readonly rootPath: string;
};

/** A registered repository as the Node recorded it, with its live Session worktrees. */
export type RecordedRepository = {
  readonly gitCommonDirectory: string;
  readonly gitCommonIdentity: RecordedIdentity;
  /** When the Node registered it: its folders existed before. */
  readonly recordedAt: string;
  readonly repositoryId: string;
  readonly rootIdentity: RecordedIdentity;
  readonly rootPath: string;
  readonly worktrees: readonly RecordedWorktree[];
};

/** A repository whose volume a reboot renumbered, from `from` to `to`, and the worktrees that moved with it. */
export type Readoption = {
  readonly from: bigint;
  readonly repository: RecordedRepository;
  readonly to: bigint;
  readonly worktrees: readonly RecordedWorktree[];
};

/** How long one folder may take: a hung mount answers nothing and holds up no start. */
const FOLDER_DEADLINE = Duration.seconds(2);
/** How far a folder's birth may pass its record's time, for a clock the host set back. */
const BIRTH_SLACK_NANOSECONDS = 60_000_000_000n;

/** The folder within the deadline. The check runs detached, so a hung call still closes its descriptor once it returns. */
const currentFolder = (path: string) =>
  Effect.forkDetach(openOwnedDirectory(path)).pipe(
    Effect.flatMap((fiber) =>
      Fiber.join(fiber).pipe(Effect.timeoutOption(FOLDER_DEADLINE)),
    ),
    Effect.map(Option.flatten),
  );

/** A folder the record names: its path, the inode it recorded, and when it recorded the folder, if its birth counts. */
type ExpectedFolder = {
  readonly inode?: bigint;
  readonly path: string;
  readonly recordedAt?: string;
};

/** Born before the record, where the platform reports a birth: a folder made later is another folder. */
const bornBefore = (
  folder: { readonly birthtimeNs: bigint },
  recordedAt?: string,
): boolean =>
  recordedAt === undefined ||
  folder.birthtimeNs === 0n ||
  folder.birthtimeNs <=
    BigInt(Date.parse(recordedAt)) * 1_000_000n + BIRTH_SLACK_NANOSECONDS;

/** The expected folder is on the `to` volume today, with its recorded inode. */
const movedTo = Effect.fn("RepositoryReadoption.movedTo")(function* (
  expected: ExpectedFolder,
  to: bigint,
) {
  const current = yield* currentFolder(expected.path);
  return (
    Option.isSome(current) &&
    current.value.dev === to &&
    (expected.inode === undefined || current.value.ino === expected.inode) &&
    bornBefore(current.value, expected.recordedAt)
  );
});

/**
 * The repository's folders: its root and Git common directory with their
 * recorded inodes, and the common directory's `objects` and `refs`, which a
 * Git repository keeps from its start. The host made each before the record.
 */
const repositoryFolders = ({
  gitCommonDirectory,
  gitCommonIdentity,
  recordedAt,
  rootIdentity,
  rootPath,
}: RecordedRepository): readonly ExpectedFolder[] => [
  { inode: rootIdentity.inode, path: rootPath, recordedAt },
  { inode: gitCommonIdentity.inode, path: gitCommonDirectory, recordedAt },
  { path: join(gitCommonDirectory, "objects"), recordedAt },
  { path: join(gitCommonDirectory, "refs"), recordedAt },
];

/** A worktree moves with its repository: the same Git common directory, every recorded device the repository's old one, and its root and Git directory on the new one. */
const worktreeMoved = (
  { from, repository, to }: Omit<Readoption, "worktrees">,
  worktree: RecordedWorktree,
) =>
  worktree.gitCommonDirectory === repository.gitCommonDirectory &&
  worktree.gitCommonIdentity.inode === repository.gitCommonIdentity.inode &&
  [
    worktree.rootIdentity,
    worktree.gitDirectoryIdentity,
    worktree.gitCommonIdentity,
  ].every(({ device }) => device === from)
    ? Effect.map(
        Effect.forEach(
          [
            { inode: worktree.rootIdentity.inode, path: worktree.rootPath },
            {
              inode: worktree.gitDirectoryIdentity.inode,
              path: worktree.gitDirectory,
            },
          ],
          (expected) => movedTo(expected, to),
        ),
        (moved) => moved.every(Boolean),
      )
    : Effect.succeed(false);

/**
 * How a reboot renumbered the volume under a registered repository, when
 * one did: every folder it names keeps its path and inode, predates the
 * record, and moved from the one recorded device to one new device. Its
 * worktrees move with it alone, so no worktree ever holds a device its
 * repository does not. None for anything else, which every check then
 * refuses as before.
 */
const proveReadoption = Effect.fn("RepositoryReadoption.prove")(function* (
  repository: RecordedRepository,
) {
  const from = repository.rootIdentity.device;
  const root = yield* currentFolder(repository.rootPath);
  if (
    Option.isNone(root) ||
    root.value.dev === from ||
    repository.gitCommonIdentity.device !== from
  )
    return Option.none<Readoption>();
  const proven = { from, repository, to: root.value.dev };
  const folders = yield* Effect.forEach(
    repositoryFolders(repository),
    (expected) => movedTo(expected, proven.to),
  );
  if (!folders.every(Boolean)) return Option.none<Readoption>();
  const worktrees = yield* Effect.filter(repository.worktrees, (worktree) =>
    worktreeMoved(proven, worktree),
  );
  return Option.some<Readoption>({ ...proven, worktrees });
});

/**
 * Proves a recorded repository's renumbered volume at the Node's start. It
 * reads the host's folders; a test provides its own proof.
 */
export class RepositoryReadoption extends Context.Reference<{
  readonly prove: (
    repository: RecordedRepository,
  ) => Effect.Effect<Option.Option<Readoption>>;
}>("@maiaos/node/project-workspace/RepositoryReadoption", {
  defaultValue: () => ({ prove: proveReadoption }),
}) {}
