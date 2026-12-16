import { appendDerivedEvent } from "../../storage/journal/index.js";
import { inImmediateTransaction } from "../../storage/transaction/index.js";
import type {
  RevalidatableRepositoryIdentity,
  VolumeRenumbering,
} from "../repository/index.js";

/** The Node's connection, as the journal takes it. */
type DatabaseSync = Parameters<typeof appendDerivedEvent>[0];

/** A repository root or a Session worktree as the Node recorded it, and which row holds it. */
export type RecordedRepositoryIdentity = RevalidatableRepositoryIdentity & {
  readonly subject: "repository" | "worktree";
  readonly subjectId: string;
};

/** A record whose volume renumbered, and how. */
export type Readoption = {
  readonly recorded: RecordedRepositoryIdentity;
  readonly renumbering: VolumeRenumbering;
};

type IdentityRow = {
  readonly gitCommonDevice: string;
  readonly gitCommonDirectory: string;
  readonly gitCommonInode: string;
  readonly gitDirectory?: string;
  readonly gitDirectoryDevice?: string;
  readonly gitDirectoryInode?: string;
  readonly rootDevice: string;
  readonly rootInode: string;
  readonly rootPath: string;
  readonly subjectId: string;
};

const COMMON_COLUMNS = `root_path AS rootPath, root_device AS rootDevice,
  root_inode AS rootInode, git_common_directory AS gitCommonDirectory,
  git_common_device AS gitCommonDevice, git_common_inode AS gitCommonInode`;

const identity = (device: string, inode: string) => ({
  device: BigInt(device),
  inode: BigInt(inode),
});

const recordOf = (
  subject: RecordedRepositoryIdentity["subject"],
  row: IdentityRow,
): RecordedRepositoryIdentity => ({
  gitCommonDirectory: row.gitCommonDirectory,
  gitCommonDirectoryIdentity: identity(row.gitCommonDevice, row.gitCommonInode),
  ...(row.gitDirectory === undefined ||
  row.gitDirectoryDevice === undefined ||
  row.gitDirectoryInode === undefined
    ? {}
    : {
        gitDirectory: row.gitDirectory,
        gitDirectoryIdentity: identity(
          row.gitDirectoryDevice,
          row.gitDirectoryInode,
        ),
      }),
  rootIdentity: identity(row.rootDevice, row.rootInode),
  rootPath: row.rootPath,
  subject,
  subjectId: row.subjectId,
});

/** Every registered repository root and every Session worktree, with the identities the Node checks before each use. */
export const listRecordedRepositoryIdentities = (
  database: DatabaseSync,
): readonly RecordedRepositoryIdentity[] => [
  ...database
    .prepare(
      `SELECT repository_id AS subjectId, ${COMMON_COLUMNS} FROM repositories`,
    )
    .all()
    .map((row) => recordOf("repository", row as IdentityRow)),
  ...database
    .prepare(
      `SELECT checkout_id AS subjectId, ${COMMON_COLUMNS},
         git_directory AS gitDirectory,
         git_directory_device AS gitDirectoryDevice,
         git_directory_inode AS gitDirectoryInode
       FROM execution_worktree_identities`,
    )
    .all()
    .map((row) => recordOf("worktree", row as IdentityRow)),
];

/** Each update names the device and inodes the Node read, so a row that changed since stays unchanged. */
const UPDATE_SQL = {
  repository: `UPDATE repositories SET root_device = :to,
      git_common_device = :to, updated_at = :recordedAt
    WHERE repository_id = :id AND root_device = :from AND root_inode = :root
      AND git_common_device = :from AND git_common_inode = :common`,
  worktree: `UPDATE execution_worktree_identities SET root_device = :to,
      git_directory_device = :to, git_common_device = :to,
      updated_at = :recordedAt
    WHERE checkout_id = :id AND root_device = :from AND root_inode = :root
      AND git_common_device = :from AND git_common_inode = :common
      AND git_directory_device = :from AND git_directory_inode = :gitDirectory`,
} as const;

/** The values an update compares and writes: the identity the Node read, and the new device. */
const updateParameters = (
  { recorded, renumbering }: Readoption,
  recordedAt: string,
) => ({
  common: recorded.gitCommonDirectoryIdentity.inode.toString(),
  from: renumbering.from.toString(),
  id: recorded.subjectId,
  recordedAt,
  root: recorded.rootIdentity.inode.toString(),
  to: renumbering.to.toString(),
  ...(recorded.subject === "worktree"
    ? { gitDirectory: String(recorded.gitDirectoryIdentity?.inode) }
    : {}),
});

const readopt = (
  database: DatabaseSync,
  { recorded, renumbering }: Readoption,
  recordedAt: string,
): boolean => {
  const { changes } = database
    .prepare(UPDATE_SQL[recorded.subject])
    .run(updateParameters({ recorded, renumbering }, recordedAt));
  if (changes !== 1) return false;
  appendDerivedEvent(database, {
    aggregateId: "node",
    aggregateType: "node",
    kind: "node.repository.readopted",
    payloadJson: JSON.stringify({
      fromDevice: renumbering.from.toString(),
      subject: recorded.subject,
      subjectId: recorded.subjectId,
      toDevice: renumbering.to.toString(),
    }),
    recordedAt,
  });
  return true;
};

/**
 * Records the new device of every record whose volume renumbered, each with
 * a `node.repository.readopted` event, in one transaction: every later check
 * and every restart then compares against what the volume reports now.
 * Answers the count of records it moved.
 */
export const readoptRenumberedVolumes = (
  database: DatabaseSync,
  readoptions: readonly Readoption[],
  recordedAt: string,
): number =>
  readoptions.length === 0
    ? 0
    : inImmediateTransaction(
        database,
        () =>
          readoptions.filter((readoption) =>
            readopt(database, readoption, recordedAt),
          ).length,
      );
