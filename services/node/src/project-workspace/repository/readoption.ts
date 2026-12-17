import { join } from "node:path";

import { Clock, Context, Duration, Effect, Fiber, Option } from "effect";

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
  /** When the Node recorded it, in nanoseconds since the epoch: its folders existed before. */
  readonly recordedAtNs: bigint;
  readonly rootIdentity: RecordedIdentity;
  readonly rootPath: string;
};

/** A registered repository as the Node recorded it, with its live Session worktrees. */
export type RecordedRepository = {
  readonly gitCommonDirectory: string;
  readonly gitCommonIdentity: RecordedIdentity;
  /** When the Node registered it, in nanoseconds since the epoch: its folders existed before. */
  readonly recordedAtNs: bigint;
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

/** Why a repository on a renumbered volume keeps its record. */
export type ReadoptionRefusalReason =
  | "birth_time_unavailable"
  | "start_deadline"
  | "unproven"
  | "volume_unresponsive";

/** What the start found for one registered repository. */
export type ReadoptionProof =
  | { readonly kind: "readopt"; readonly readoption: Readoption }
  | {
      readonly kind: "refused";
      readonly reason: ReadoptionRefusalReason;
      readonly repositoryId: string;
    }
  | { readonly kind: "unchanged" };

/** A folder as a probe reads it. */
export type FolderFacts = {
  readonly birthtimeNs: bigint;
  readonly dev: bigint;
  readonly ino: bigint;
};

/** Reads one folder; none when its path does not name an owned directory alone. */
export type FolderProbe = (
  path: string,
) => Effect.Effect<Option.Option<FolderFacts>>;

/** How long one folder may take before its volume counts as unresponsive. */
const FOLDER_DEADLINE_MS = 2000;
/** How long the whole start-time pass may take. */
const PASS_DEADLINE_MS = 10_000;
/**
 * The count of probes that may time out in one pass. A probe that never returns
 * holds one of the host's four file system threads until it does, so the
 * pass stops reading folders after the second and keeps two free.
 */
const MAX_HUNG_PROBES = 2;
/** How far a folder's birth may pass its record's time, for a clock the host set back. */
const BIRTH_SLACK_NANOSECONDS = 60_000_000_000n;

/**
 * One start's pass: its probe, its deadline, and the recorded devices whose
 * volume did not answer, so no second probe waits on a hung mount, and no
 * probe at all once `MAX_HUNG_PROBES` did.
 */
type Pass = {
  readonly endsAt: number;
  readonly hung: Set<bigint>;
  readonly probe: FolderProbe;
};

/** A folder within its deadline, or the pass's when that comes first. On timeout the probe stops, and closes what it opened once the call returns. */
const probed = Effect.fn("RepositoryReadoption.probed")(function* (
  pass: Pass,
  path: string,
) {
  if (pass.hung.size >= MAX_HUNG_PROBES) return "volume_unresponsive" as const;
  const left = pass.endsAt - (yield* Clock.currentTimeMillis);
  if (left <= 0) return "start_deadline" as const;
  const wait = Math.min(FOLDER_DEADLINE_MS, left);
  const fiber = yield* Effect.forkDetach(pass.probe(path));
  const answer = yield* Fiber.join(fiber).pipe(
    Effect.timeoutOption(Duration.millis(wait)),
  );
  if (Option.isSome(answer)) return answer.value;
  yield* Effect.forkDetach(Fiber.interrupt(fiber));
  return wait < FOLDER_DEADLINE_MS
    ? ("start_deadline" as const)
    : ("volume_unresponsive" as const);
});

/** A folder the record names: its path, the inode it recorded if any, and when it recorded the folder. */
type ExpectedFolder = {
  readonly inode?: bigint;
  readonly path: string;
  readonly recordedAtNs: bigint;
};

/**
 * Whether a folder read on the `to` volume proves it moved: its recorded
 * inode, and a birth before the record. No birth time is no evidence, so it
 * refuses too.
 */
const folderVerdict = (
  folder: FolderFacts,
  expected: ExpectedFolder,
  to: bigint,
): "moved" | ReadoptionRefusalReason => {
  if (
    folder.dev !== to ||
    (expected.inode !== undefined && folder.ino !== expected.inode)
  )
    return "unproven";
  if (folder.birthtimeNs <= 0n) return "birth_time_unavailable";
  return folder.birthtimeNs <= expected.recordedAtNs + BIRTH_SLACK_NANOSECONDS
    ? "moved"
    : "unproven";
};

/** Reads and judges one expected folder; an unresponsive volume marks its recorded device. */
const folderMoved = Effect.fn("RepositoryReadoption.folderMoved")(function* (
  pass: Pass,
  readoption: Pick<Readoption, "from" | "to">,
  expected: ExpectedFolder,
) {
  const answer = yield* probed(pass, expected.path);
  if (answer === "volume_unresponsive") pass.hung.add(readoption.from);
  if (typeof answer === "string") return answer;
  return Option.isSome(answer)
    ? folderVerdict(answer.value, expected, readoption.to)
    : "unproven";
});

/** The first refusal among the folders, read in order; `moved` when every one moved. */
const allMoved = (
  pass: Pass,
  readoption: Pick<Readoption, "from" | "to">,
  folders: readonly ExpectedFolder[],
) =>
  Effect.reduce(
    folders,
    (): "moved" | ReadoptionRefusalReason => "moved",
    (verdict, expected) =>
      verdict === "moved"
        ? folderMoved(pass, readoption, expected)
        : Effect.succeed(verdict),
  );

/**
 * The repository's folders after its root: the Git common directory with its
 * recorded inode, and that directory's `objects` and `refs`, which a Git
 * repository keeps from its start. Each predates the record.
 */
const repositoryFolders = ({
  gitCommonDirectory,
  gitCommonIdentity,
  recordedAtNs,
}: RecordedRepository): readonly ExpectedFolder[] => [
  { inode: gitCommonIdentity.inode, path: gitCommonDirectory, recordedAtNs },
  { path: join(gitCommonDirectory, "objects"), recordedAtNs },
  { path: join(gitCommonDirectory, "refs"), recordedAtNs },
];

/**
 * A worktree moves with its repository alone: the same Git common
 * directory, every recorded device the repository's old one, and its root
 * and Git directory on the new one, each with its inode and older than the
 * worktree's record.
 */
const worktreeMoved = (
  pass: Pass,
  { from, repository, to }: Omit<Readoption, "worktrees">,
  worktree: RecordedWorktree,
) =>
  !pass.hung.has(from) &&
  worktree.gitCommonDirectory === repository.gitCommonDirectory &&
  worktree.gitCommonIdentity.inode === repository.gitCommonIdentity.inode &&
  [
    worktree.rootIdentity,
    worktree.gitDirectoryIdentity,
    worktree.gitCommonIdentity,
  ].every(({ device }) => device === from)
    ? Effect.map(
        allMoved(pass, { from, to }, [
          {
            inode: worktree.rootIdentity.inode,
            path: worktree.rootPath,
            recordedAtNs: worktree.recordedAtNs,
          },
          {
            inode: worktree.gitDirectoryIdentity.inode,
            path: worktree.gitDirectory,
            recordedAtNs: worktree.recordedAtNs,
          },
        ]),
        (verdict) => verdict === "moved",
      )
    : Effect.succeed(false);

/** The root as the repository recorded it. */
const rootFolder = (repository: RecordedRepository): ExpectedFolder => ({
  inode: repository.rootIdentity.inode,
  path: repository.rootPath,
  recordedAtNs: repository.recordedAtNs,
});

const refused = (
  repository: RecordedRepository,
  reason: ReadoptionRefusalReason,
): ReadoptionProof => ({
  kind: "refused",
  reason,
  repositoryId: repository.repositoryId,
});

/**
 * How a reboot renumbered the volume under one registered repository, when
 * one did. Its root, read once, is on a new device; then every folder it
 * names keeps its path and inode, predates the record, and moved from the
 * one recorded device to that new device. Its worktrees move with it alone,
 * so no worktree ever holds a device its repository does not. A root that
 * is missing, a link or on its recorded device leaves the record unchanged.
 */
const proveRepository = Effect.fn("RepositoryReadoption.prove")(function* (
  pass: Pass,
  repository: RecordedRepository,
) {
  const from = repository.rootIdentity.device;
  if (pass.hung.has(from)) return refused(repository, "volume_unresponsive");
  const root = yield* probed(pass, repository.rootPath);
  if (root === "volume_unresponsive") pass.hung.add(from);
  if (typeof root === "string") return refused(repository, root);
  if (Option.isNone(root) || root.value.dev === from)
    return { kind: "unchanged" } as const;
  const moved = { from, repository, to: root.value.dev };
  if (repository.gitCommonIdentity.device !== from)
    return refused(repository, "unproven");
  const rootVerdict = folderVerdict(
    root.value,
    rootFolder(repository),
    moved.to,
  );
  if (rootVerdict !== "moved") return refused(repository, rootVerdict);
  const verdict = yield* allMoved(pass, moved, repositoryFolders(repository));
  if (verdict !== "moved") return refused(repository, verdict);
  const worktrees = yield* Effect.filter(repository.worktrees, (worktree) =>
    worktreeMoved(pass, moved, worktree),
  );
  return { kind: "readopt", readoption: { ...moved, worktrees } } as const;
});

/** A proof that reads folders through `probe`; the Node's reads the host's own folders. */
export const makeRepositoryReadoption = (probe: FolderProbe) => ({
  prove: Effect.fn("RepositoryReadoption.proveAll")(function* (
    repositories: readonly RecordedRepository[],
  ) {
    const pass: Pass = {
      endsAt: (yield* Clock.currentTimeMillis) + PASS_DEADLINE_MS,
      hung: new Set(),
      probe,
    };
    return yield* Effect.forEach(repositories, (repository) =>
      proveRepository(pass, repository),
    );
  }),
});

/**
 * Proves the renumbered volumes of the registered repositories at the
 * Node's start. It reads the host's folders; a test provides its own probe.
 */
export class RepositoryReadoption extends Context.Reference<{
  readonly prove: (
    repositories: readonly RecordedRepository[],
  ) => Effect.Effect<readonly ReadoptionProof[]>;
}>("@maiaos/node/project-workspace/RepositoryReadoption", {
  defaultValue: () => makeRepositoryReadoption(openOwnedDirectory),
}) {}
