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

/** A repository or worktree whose new identity an unrelated record holds: it keeps its record. */
export type ReadoptionRefusal = {
  readonly reason: "identity_conflict";
  readonly subject: "repository" | "worktree";
  readonly subjectId: string;
};

/**
 * The two phases of a move. `stage` takes a row the Node proved, by
 * compare-and-set on the device, inodes and state of the proof, to a
 * device value of its own that no folder has; `settle` takes it to its new
 * device; `restore` takes it back to its old one when an unrelated record
 * holds the new identity. Staging first frees every old identity, so
 * volumes that swapped numbers, in a ring or a chain, all move.
 */
const MOVE_SQL = {
  repository: {
    restore: `UPDATE repositories SET root_device = :from,
        git_common_device = :from
      WHERE repository_id = :id AND root_device = :stage`,
    settle: `UPDATE repositories SET root_device = :to,
        git_common_device = :to, updated_at = :recordedAt
      WHERE repository_id = :id AND root_device = :stage`,
    stage: `UPDATE repositories SET root_device = :stage,
        git_common_device = :stage
      WHERE repository_id = :id AND root_device = :from AND root_inode = :root
        AND git_common_device = :from AND git_common_inode = :common`,
  },
  worktree: {
    restore: `UPDATE execution_worktree_identities SET root_device = :from,
        git_directory_device = :from, git_common_device = :from
      WHERE checkout_id = :id AND root_device = :stage`,
    settle: `UPDATE execution_worktree_identities SET root_device = :to,
        git_directory_device = :to, git_common_device = :to,
        lifecycle_state = 'ready',
        revision = revision + (lifecycle_state = 'moved'),
        updated_at = :recordedAt
      WHERE checkout_id = :id AND root_device = :stage`,
    stage: `UPDATE execution_worktree_identities SET root_device = :stage,
        git_directory_device = :stage, git_common_device = :stage
      WHERE checkout_id = :id AND lifecycle_state = :state
        AND root_device = :from AND root_inode = :root
        AND git_common_device = :from AND git_common_inode = :common
        AND git_directory_device = :from AND git_directory_inode = :gitDirectory`,
  },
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

/** One row to move: its event, and the values its stage compares. */
type Row = {
  readonly moved: Moved;
  readonly proven: Readonly<Record<string, string>>;
};

/** One readoption's devices: old, staged and new. */
type Move = {
  readonly from: string;
  readonly stage: string;
  readonly to: string;
};

type Write = {
  readonly append: AppendEvent;
  readonly recordedAt: string;
  readonly refused: ReadoptionRefusal[];
  readonly store: StoreConnection;
};

const repositoryMove = ({ repository }: Readoption): Row => ({
  moved: {
    gitCommonInode: repository.gitCommonIdentity.inode,
    rootInode: repository.rootIdentity.inode,
    subject: "repository",
    subjectId: repository.repositoryId,
  },
  proven: {
    common: repository.gitCommonIdentity.inode.toString(),
    root: repository.rootIdentity.inode.toString(),
  },
});

const worktreeMove = (worktree: RecordedWorktree): Row => ({
  moved: {
    gitCommonInode: worktree.gitCommonIdentity.inode,
    gitDirectoryInode: worktree.gitDirectoryIdentity.inode,
    ...(worktree.lifecycleState === "moved" ? { previousState: "moved" } : {}),
    rootInode: worktree.rootIdentity.inode,
    subject: "worktree",
    subjectId: worktree.checkoutId,
  },
  proven: {
    common: worktree.gitCommonIdentity.inode.toString(),
    gitDirectory: worktree.gitDirectoryIdentity.inode.toString(),
    root: worktree.rootIdentity.inode.toString(),
    state: worktree.lifecycleState,
  },
});

const changedOne = (
  write: Write,
  sql: string,
  values: Readonly<Record<string, string>>,
): boolean => Number(write.store.prepare(sql).run(values).changes) === 1;

const stage = (write: Write, move: Move, { moved, proven }: Row): boolean =>
  changedOne(write, MOVE_SQL[moved.subject].stage, {
    from: move.from,
    id: moved.subjectId,
    stage: move.stage,
    ...proven,
  });

const restore = (write: Write, move: Move, { moved }: Row): void => {
  changedOne(write, MOVE_SQL[moved.subject].restore, {
    from: move.from,
    id: moved.subjectId,
    stage: move.stage,
  });
};

/** The `node.repository.readopted` event of one moved row. */
const readoptedEvent = (write: Write, move: Move, moved: Moved) => ({
  aggregateId: "repository",
  aggregateType: "node",
  kind: "node.repository.readopted",
  payloadJson: JSON.stringify({
    fromDevice: move.from,
    gitCommonInode: moved.gitCommonInode.toString(),
    gitDirectoryInode: moved.gitDirectoryInode?.toString(),
    previousState: moved.previousState,
    rootInode: moved.rootInode.toString(),
    subject: moved.subject,
    subjectId: moved.subjectId,
    toDevice: move.to,
  }),
  recordedAt: write.recordedAt,
});

/** SQLite's extended code for a broken UNIQUE constraint: another recorded identity holds the new one. */
const SQLITE_CONSTRAINT_UNIQUE = 2067;

const holdsIdentity = (error: unknown): boolean =>
  typeof error === "object" &&
  error !== null &&
  Reflect.get(error, "errcode") === SQLITE_CONSTRAINT_UNIQUE;

/**
 * Takes a staged row to its new device in a savepoint. An unrelated record
 * that holds the new identity sends it back to its old device and records
 * the refusal; any other failure, or a way back another move took, fails
 * the whole transaction, and nothing moves.
 */
const settle = (write: Write, move: Move, row: Row): boolean => {
  write.store.exec("SAVEPOINT readopt");
  try {
    changedOne(write, MOVE_SQL[row.moved.subject].settle, {
      id: row.moved.subjectId,
      recordedAt: write.recordedAt,
      stage: move.stage,
      to: move.to,
    });
    write.store.exec("RELEASE readopt");
  } catch (error) {
    write.store.exec("ROLLBACK TO readopt");
    write.store.exec("RELEASE readopt");
    if (!holdsIdentity(error)) throw error;
    restore(write, move, row);
    write.refused.push({
      reason: "identity_conflict",
      subject: row.moved.subject,
      subjectId: row.moved.subjectId,
    });
    return false;
  }
  write.append(readoptedEvent(write, move, row.moved));
  return true;
};

/** A readoption whose repository staged, with the worktrees that staged with it. */
type Staged = {
  readonly move: Move;
  readonly repository: Row;
  readonly worktrees: readonly Row[];
};

const staged = (
  write: Write,
  readoption: Readoption,
  index: number,
): readonly Staged[] => {
  const move = {
    from: readoption.from.toString(),
    stage: `readopt-${String(index)}`,
    to: readoption.to.toString(),
  };
  const repository = repositoryMove(readoption);
  if (!stage(write, move, repository)) return [];
  const worktrees = readoption.worktrees
    .map(worktreeMove)
    .filter((row) => stage(write, move, row));
  return [{ move, repository, worktrees }];
};

/** Settles the repository, then its worktrees; no worktree moves unless its repository did. */
const settled = (write: Write, { move, repository, worktrees }: Staged) => {
  if (!settle(write, move, repository)) {
    worktrees.forEach((row) => {
      restore(write, move, row);
    });
    return 0;
  }
  return 1 + worktrees.filter((row) => settle(write, move, row)).length;
};

/**
 * Records the new device of each renumbered repository and the worktrees
 * that moved with it, each with a `node.repository.readopted` event, in one
 * transaction: every proven row stages first, then settles. Answers the
 * count of rows it moved and the rows that keep their record.
 */
export const readoptRenumberedVolumes = (
  input: Omit<Write, "refused"> & {
    readonly readoptions: readonly Readoption[];
  },
): {
  readonly moved: number;
  readonly refused: readonly ReadoptionRefusal[];
} =>
  input.store.inImmediateTransaction(() => {
    const write: Write = { ...input, refused: [] };
    const moves = input.readoptions.flatMap((readoption, index) =>
      staged(write, readoption, index),
    );
    const moved = moves.reduce(
      (total, move) => total + settled(write, move),
      0,
    );
    return { moved, refused: write.refused };
  });
