import { Option, Schema } from "effect";

import type { StoreConnection } from "../../storage/transaction/index.js";
import type {
  Readoption,
  RecordedRepository,
  RecordedWorktree,
} from "../repository/index.js";

const fileNumber = Schema.String.check(Schema.isPattern(/^[0-9]{1,20}$/u));
/** A recorded time the Node can compare a folder's birth with. */
const recordedTime = Schema.String.check(
  Schema.makeFilter((value) => Number.isFinite(Date.parse(value))),
);

const repositoryRow = Schema.Struct({
  createdAt: recordedTime,
  gitCommonDevice: fileNumber,
  gitCommonDirectory: Schema.String,
  gitCommonInode: fileNumber,
  repositoryId: Schema.String,
  rootDevice: fileNumber,
  rootInode: fileNumber,
  rootPath: Schema.String,
});
const decodeRepository = Schema.decodeUnknownOption(repositoryRow);

const worktreeRow = Schema.Struct({
  checkoutId: Schema.String,
  createdAt: recordedTime,
  gitCommonDevice: fileNumber,
  gitCommonDirectory: Schema.String,
  gitCommonInode: fileNumber,
  gitDirectory: Schema.String,
  gitDirectoryDevice: fileNumber,
  gitDirectoryInode: fileNumber,
  lifecycleState: Schema.Literals(["moved", "ready"]),
  repositoryId: Schema.String,
  rootDevice: fileNumber,
  rootInode: fileNumber,
  rootPath: Schema.String,
});
const decodeWorktree = Schema.decodeUnknownOption(worktreeRow);

const identity = (device: string, inode: string) => ({
  device: BigInt(device),
  inode: BigInt(inode),
});

const nanoseconds = (time: string): bigint =>
  BigInt(Date.parse(time)) * 1_000_000n;

const worktreeOf = (row: typeof worktreeRow.Type): RecordedWorktree => ({
  checkoutId: row.checkoutId,
  gitCommonDirectory: row.gitCommonDirectory,
  gitCommonIdentity: identity(row.gitCommonDevice, row.gitCommonInode),
  gitDirectory: row.gitDirectory,
  gitDirectoryIdentity: identity(row.gitDirectoryDevice, row.gitDirectoryInode),
  lifecycleState: row.lifecycleState,
  recordedAtNs: nanoseconds(row.createdAt),
  rootIdentity: identity(row.rootDevice, row.rootInode),
  rootPath: row.rootPath,
});

const repositoryOf = (
  row: typeof repositoryRow.Type,
  worktrees: readonly (typeof worktreeRow.Type)[],
): RecordedRepository => ({
  gitCommonDirectory: row.gitCommonDirectory,
  gitCommonIdentity: identity(row.gitCommonDevice, row.gitCommonInode),
  recordedAtNs: nanoseconds(row.createdAt),
  repositoryId: row.repositoryId,
  rootIdentity: identity(row.rootDevice, row.rootInode),
  rootPath: row.rootPath,
  worktrees: worktrees
    .filter(({ repositoryId }) => repositoryId === row.repositoryId)
    .map(worktreeOf),
});

const COMMON_COLUMNS = `root_path AS rootPath, root_device AS rootDevice,
  root_inode AS rootInode, git_common_directory AS gitCommonDirectory,
  git_common_device AS gitCommonDevice, git_common_inode AS gitCommonInode,
  created_at AS createdAt`;

/** The live Session worktrees: a removed or missing one, one Maia removes now, or one whose row does not decode keeps its record. */
const liveWorktrees = (store: StoreConnection) =>
  store
    .prepare(
      `SELECT checkout_id AS checkoutId, repository_id AS repositoryId,
        ${COMMON_COLUMNS}, git_directory AS gitDirectory,
        git_directory_device AS gitDirectoryDevice,
        git_directory_inode AS gitDirectoryInode,
        lifecycle_state AS lifecycleState
       FROM execution_worktree_identities
       WHERE lifecycle_state IN ('ready', 'moved')`,
    )
    .all()
    .flatMap((row) => Option.toArray(decodeWorktree(row)));

/** The registered repositories with their live worktrees, and the IDs of the rows that do not decode, which keep their record. */
export const listRecordedRepositories = (
  store: StoreConnection,
): {
  readonly recorded: readonly RecordedRepository[];
  readonly unreadable: readonly string[];
} => {
  const worktrees = liveWorktrees(store);
  const rows = store
    .prepare(
      `SELECT repository_id AS repositoryId, ${COMMON_COLUMNS}
       FROM repositories`,
    )
    .all();
  const recorded: RecordedRepository[] = [];
  const unreadable: string[] = [];
  rows.forEach((row) => {
    Option.match(decodeRepository(row), {
      onNone: () => unreadable.push(String(row.repositoryId)),
      onSome: (decoded) => recorded.push(repositoryOf(decoded, worktrees)),
    });
  });
  return { recorded, unreadable };
};

/** Appends one event in the open transaction, as the Node's journal does. */
export type AppendEvent = (event: {
  readonly aggregateId: string;
  readonly aggregateType: string;
  readonly kind: string;
  readonly payloadJson: string;
  readonly recordedAt: string;
}) => void;

/** A repository or worktree whose new device another recorded identity holds, and why it keeps its record. */
export type ReadoptionRefusal = {
  readonly reason: "identity_conflict" | "readopt_cycle";
  readonly subject: "repository" | "worktree";
  readonly subjectId: string;
};

/** Each update names the device, inodes and state the Node proved, so a row that changed since keeps its values. */
const UPDATE_SQL = {
  repository: `UPDATE repositories SET root_device = :to,
      git_common_device = :to, updated_at = :recordedAt
    WHERE repository_id = :id AND root_device = :from AND root_inode = :root
      AND git_common_device = :from AND git_common_inode = :common`,
  worktree: `UPDATE execution_worktree_identities SET root_device = :to,
      git_directory_device = :to, git_common_device = :to,
      lifecycle_state = 'ready',
      revision = revision + (lifecycle_state = 'moved'),
      updated_at = :recordedAt
    WHERE checkout_id = :id AND lifecycle_state = :state
      AND root_device = :from AND root_inode = :root
      AND git_common_device = :from AND git_common_inode = :common
      AND git_directory_device = :from AND git_directory_inode = :gitDirectory`,
} as const;

/** The subject an event names, and the inodes the Node verified for it. */
type Moved = {
  readonly gitCommonInode: bigint;
  readonly gitDirectoryInode?: bigint;
  readonly previousState?: "moved";
  readonly rootInode: bigint;
  readonly subject: "repository" | "worktree";
  readonly subjectId: string;
};

type Write = {
  readonly append: AppendEvent;
  readonly readoption: Readoption;
  readonly recordedAt: string;
  readonly refused: ReadoptionRefusal[];
  readonly store: StoreConnection;
};

/** The `node.repository.readopted` event of one moved row. */
const readoptedEvent = (write: Write, moved: Moved) => ({
  aggregateId: "repository",
  aggregateType: "node",
  kind: "node.repository.readopted",
  payloadJson: JSON.stringify({
    fromDevice: write.readoption.from.toString(),
    gitCommonInode: moved.gitCommonInode.toString(),
    gitDirectoryInode: moved.gitDirectoryInode?.toString(),
    previousState: moved.previousState,
    rootInode: moved.rootInode.toString(),
    subject: moved.subject,
    subjectId: moved.subjectId,
    toDevice: write.readoption.to.toString(),
  }),
  recordedAt: write.recordedAt,
});

const moveRow = (
  write: Write,
  moved: Moved,
  extra: Readonly<Record<string, string>> = {},
): boolean => {
  const { from, to } = write.readoption;
  const { changes } = write.store.prepare(UPDATE_SQL[moved.subject]).run({
    common: moved.gitCommonInode.toString(),
    from: from.toString(),
    id: moved.subjectId,
    recordedAt: write.recordedAt,
    root: moved.rootInode.toString(),
    to: to.toString(),
    ...extra,
  });
  if (Number(changes) !== 1) return false;
  write.append(readoptedEvent(write, moved));
  return true;
};

/** SQLite's extended code for a broken UNIQUE constraint: another recorded identity holds the new one. */
const SQLITE_CONSTRAINT_UNIQUE = 2067;

const holdsIdentity = (error: unknown): boolean =>
  typeof error === "object" &&
  error !== null &&
  Reflect.get(error, "errcode") === SQLITE_CONSTRAINT_UNIQUE;

/**
 * Runs `move` in a savepoint. Another recorded identity on the new device
 * undoes that move alone and records the refusal; any other failure undoes
 * it and fails the whole transaction.
 */
const isolated = (
  write: Write,
  refusal: Omit<ReadoptionRefusal, "reason">,
  move: () => boolean,
): boolean => {
  write.store.exec("SAVEPOINT readopt");
  try {
    const moved = move();
    write.store.exec("RELEASE readopt");
    return moved;
  } catch (error) {
    write.store.exec("ROLLBACK TO readopt");
    write.store.exec("RELEASE readopt");
    if (!holdsIdentity(error)) throw error;
    write.refused.push({ ...refusal, reason: "identity_conflict" });
    return false;
  }
};

const moveWorktree = (write: Write, worktree: RecordedWorktree): boolean =>
  isolated(write, { subject: "worktree", subjectId: worktree.checkoutId }, () =>
    moveRow(
      write,
      {
        gitCommonInode: worktree.gitCommonIdentity.inode,
        gitDirectoryInode: worktree.gitDirectoryIdentity.inode,
        ...(worktree.lifecycleState === "moved"
          ? { previousState: "moved" }
          : {}),
        rootInode: worktree.rootIdentity.inode,
        subject: "worktree",
        subjectId: worktree.checkoutId,
      },
      {
        gitDirectory: worktree.gitDirectoryIdentity.inode.toString(),
        state: worktree.lifecycleState,
      },
    ),
  );

/**
 * The repository in its savepoint, then each worktree in its own: a worktree
 * whose new identity another record holds keeps its old device, which every
 * check refuses, and its repository and the other worktrees still move. No
 * worktree moves unless its repository did.
 */
const moveRepository = (write: Write): number => {
  const { repository, worktrees } = write.readoption;
  const moved = isolated(
    write,
    { subject: "repository", subjectId: repository.repositoryId },
    () =>
      moveRow(write, {
        gitCommonInode: repository.gitCommonIdentity.inode,
        rootInode: repository.rootIdentity.inode,
        subject: "repository",
        subjectId: repository.repositoryId,
      }),
  );
  return moved
    ? 1 + worktrees.filter((worktree) => moveWorktree(write, worktree)).length
    : 0;
};

const sharesInode = (left: RecordedRepository, right: RecordedRepository) =>
  left.rootIdentity.inode === right.rootIdentity.inode ||
  left.gitCommonIdentity.inode === right.gitCommonIdentity.inode;

/**
 * Two repositories whose volumes swapped numbers and share an inode: each
 * needs the identity the other holds, so neither moves, and both keep their
 * record.
 */
const inCycle = (
  readoption: Readoption,
  readoptions: readonly Readoption[],
): boolean =>
  readoptions.some(
    (other) =>
      other !== readoption &&
      other.from === readoption.to &&
      other.to === readoption.from &&
      sharesInode(other.repository, readoption.repository),
  );

/**
 * Records the new device of each renumbered repository and the worktrees
 * that moved with it, each with a `node.repository.readopted` event, in one
 * transaction with a savepoint per row. Answers the count of rows it moved
 * and the rows that keep their record, and why.
 */
export const readoptRenumberedVolumes = (
  input: Omit<Write, "readoption" | "refused"> & {
    readonly readoptions: readonly Readoption[];
  },
): {
  readonly moved: number;
  readonly refused: readonly ReadoptionRefusal[];
} =>
  input.store.inImmediateTransaction(() => {
    const refused: ReadoptionRefusal[] = [];
    const moved = input.readoptions.reduce((total, readoption) => {
      if (!inCycle(readoption, input.readoptions))
        return total + moveRepository({ ...input, readoption, refused });
      refused.push({
        reason: "readopt_cycle",
        subject: "repository",
        subjectId: readoption.repository.repositoryId,
      });
      return total;
    }, 0);
    return { moved, refused };
  });
