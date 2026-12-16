import { Schema } from "effect";

import { asNodeRuntimeError } from "../../runtime/errors/index.js";
import type { StoreConnection } from "../../storage/transaction/index.js";
import type {
  Readoption,
  RecordedRepository,
  RecordedWorktree,
} from "../repository/index.js";

const fileNumber = Schema.String.check(Schema.isPattern(/^[0-9]{1,20}$/u));

const repositoryRow = Schema.Struct({
  createdAt: Schema.String,
  gitCommonDevice: fileNumber,
  gitCommonDirectory: Schema.String,
  gitCommonInode: fileNumber,
  repositoryId: Schema.String,
  rootDevice: fileNumber,
  rootInode: fileNumber,
  rootPath: Schema.String,
});
const decodeRepositories = Schema.decodeUnknownSync(
  Schema.Array(repositoryRow),
);

const worktreeRow = Schema.Struct({
  checkoutId: Schema.String,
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
const decodeWorktrees = Schema.decodeUnknownSync(Schema.Array(worktreeRow));

const identity = (device: string, inode: string) => ({
  device: BigInt(device),
  inode: BigInt(inode),
});

const worktreeOf = (row: typeof worktreeRow.Type): RecordedWorktree => ({
  checkoutId: row.checkoutId,
  gitCommonDirectory: row.gitCommonDirectory,
  gitCommonIdentity: identity(row.gitCommonDevice, row.gitCommonInode),
  gitDirectory: row.gitDirectory,
  gitDirectoryIdentity: identity(row.gitDirectoryDevice, row.gitDirectoryInode),
  lifecycleState: row.lifecycleState,
  rootIdentity: identity(row.rootDevice, row.rootInode),
  rootPath: row.rootPath,
});

const COMMON_COLUMNS = `root_path AS rootPath, root_device AS rootDevice,
  root_inode AS rootInode, git_common_directory AS gitCommonDirectory,
  git_common_device AS gitCommonDevice, git_common_inode AS gitCommonInode`;

/** The live Session worktrees: a removed or missing one, or one Maia removes now, keeps the device it recorded. */
const liveWorktrees = (store: StoreConnection) =>
  decodeWorktrees(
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
      .all(),
  );

/** Every registered repository with its live Session worktrees. */
export const listRecordedRepositories = (
  store: StoreConnection,
): readonly RecordedRepository[] => {
  const worktrees = liveWorktrees(store);
  return decodeRepositories(
    store
      .prepare(
        `SELECT repository_id AS repositoryId, created_at AS createdAt,
          ${COMMON_COLUMNS} FROM repositories`,
      )
      .all(),
  ).map((row) => ({
    gitCommonDirectory: row.gitCommonDirectory,
    gitCommonIdentity: identity(row.gitCommonDevice, row.gitCommonInode),
    recordedAt: row.createdAt,
    repositoryId: row.repositoryId,
    rootIdentity: identity(row.rootDevice, row.rootInode),
    rootPath: row.rootPath,
    worktrees: worktrees
      .filter(({ repositoryId }) => repositoryId === row.repositoryId)
      .map(worktreeOf),
  }));
};

/** Appends one event in the open transaction, as the Node's journal does. */
export type AppendEvent = (event: {
  readonly aggregateId: string;
  readonly aggregateType: string;
  readonly kind: string;
  readonly payloadJson: string;
  readonly recordedAt: string;
}) => void;

/** A repository whose new device a recorded identity refused, and why. */
export type ReadoptionRefusal = {
  readonly code: string;
  readonly message: string;
  readonly repositoryId: string;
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

const moveWorktree = (write: Write, worktree: RecordedWorktree): boolean =>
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
  );

/** The repository, then each worktree that moved with it; none when the repository's own row changed since. */
const moveRepository = (write: Write): number => {
  const { repository, worktrees } = write.readoption;
  const moved = moveRow(write, {
    gitCommonInode: repository.gitCommonIdentity.inode,
    rootInode: repository.rootIdentity.inode,
    subject: "repository",
    subjectId: repository.repositoryId,
  });
  return moved
    ? 1 + worktrees.filter((worktree) => moveWorktree(write, worktree)).length
    : 0;
};

/** One repository in a savepoint: a refusal undoes its rows and events, and no other repository's. */
const moveIsolated = (
  write: Write,
): ReadoptionRefusal | { readonly moved: number } => {
  write.store.exec("SAVEPOINT readopt_repository");
  try {
    const moved = moveRepository(write);
    write.store.exec("RELEASE readopt_repository");
    return { moved };
  } catch (error) {
    write.store.exec("ROLLBACK TO readopt_repository");
    write.store.exec("RELEASE readopt_repository");
    const { code, message } = asNodeRuntimeError(
      error,
      "storage_conflict",
      "The repository's new device conflicts with a recorded identity.",
    );
    return {
      code,
      message,
      repositoryId: write.readoption.repository.repositoryId,
    };
  }
};

/**
 * Records the new device of each renumbered repository and the worktrees
 * that moved with it, each with a `node.repository.readopted` event, in one
 * transaction with a savepoint per repository. Answers the count of rows it
 * moved and the repositories a recorded identity refused.
 */
export const readoptRenumberedVolumes = ({
  append,
  readoptions,
  recordedAt,
  store,
}: Omit<Write, "readoption"> & {
  readonly readoptions: readonly Readoption[];
}): {
  readonly moved: number;
  readonly refused: readonly ReadoptionRefusal[];
} =>
  store.inImmediateTransaction(() => {
    const outcomes = readoptions.map((readoption) =>
      moveIsolated({ append, readoption, recordedAt, store }),
    );
    return {
      moved: outcomes.reduce(
        (total, outcome) => total + ("moved" in outcome ? outcome.moved : 0),
        0,
      ),
      refused: outcomes.filter(
        (outcome): outcome is ReadoptionRefusal => "code" in outcome,
      ),
    };
  });
