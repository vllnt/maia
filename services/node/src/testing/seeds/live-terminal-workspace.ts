import { execFile } from "node:child_process";
import type { BigIntStats } from "node:fs";
import { lstat, realpath } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { promisify } from "node:util";

import type { ResolvedProfilePaths } from "../../runtime/index.js";
import { configureDatabase } from "../../storage/schema/index.js";
import { seedSessionTestProject } from "../database/index.js";

const execFilePromise = promisify(execFile);

/** No variable a Git hook sets reaches Git here, so it cannot act on another repository. */
const gitEnvironment = Object.fromEntries([
  ["GIT_CONFIG_GLOBAL", "/dev/null"],
  ["GIT_CONFIG_NOSYSTEM", "1"],
  ["HOME", "/var/empty"],
  ["PATH", "/usr/bin:/bin"],
]);

/** Runs Git in `cwd` and returns what it printed. */
export const runGit = async (
  cwd: string,
  arguments_: readonly string[],
): Promise<string> => {
  const { stdout } = await execFilePromise("/usr/bin/git", [...arguments_], {
    cwd,
    encoding: "utf8",
    env: gitEnvironment,
  });
  return stdout;
};

/** The paths of a Node profile that keeps everything in one folder. */
export const profilePaths = (root: string): ResolvedProfilePaths => ({
  connectionDescriptorPath: join(root, "connection.json"),
  credentialPath: join(root, "auth.token"),
  databasePath: join(root, "maia.sqlite"),
  endpointAddress: join(root, "node.sock"),
  lockPath: join(root, "instance.lock"),
  observabilityPath: join(root, "events.ndjson"),
  profile: "test",
  runtimeDirectory: root,
  stateDirectory: root,
  transport: "unix",
});

const recordedAt = "2026-08-12T07:00:00.000Z";

type RepositoryCheckout = {
  readonly gitCommonDirectory: string;
  readonly gitMetadata: BigIntStats;
  readonly root: string;
  readonly rootMetadata: BigIntStats;
};

/**
 * Reads where the Git repository at `repositoryRoot` lives. In a linked
 * worktree `.git` is a file, so Git names the common directory.
 */
const inspectCheckout = async (
  repositoryRoot: string,
): Promise<RepositoryCheckout> => {
  const root = await realpath(repositoryRoot);
  const stdout = await runGit(root, [
    "rev-parse",
    "--path-format=absolute",
    "--git-common-dir",
  ]);
  const gitCommonDirectory = await realpath(stdout.trim());
  const [rootMetadata, gitMetadata] = await Promise.all([
    lstat(root, { bigint: true }),
    lstat(gitCommonDirectory, { bigint: true }),
  ]);
  return { gitCommonDirectory, gitMetadata, root, rootMetadata };
};

const insertRepository = (
  database: DatabaseSync,
  checkout: RepositoryCheckout,
): void => {
  database
    .prepare(
      `INSERT INTO repositories(
        repository_id, project_id, name, location_id, root_path,
        root_path_key, root_device, root_inode, git_common_directory,
        git_common_directory_key, git_common_device, git_common_inode,
        vcs, revision, created_at, updated_at
      ) VALUES (
        'repository_live_node', 'project_live_node', 'Live Node',
        'location_repository_live_node', ?, ?, ?, ?, ?, ?, ?, ?,
        'git', 1, ?, ?
      )`,
    )
    .run(
      checkout.root,
      checkout.root,
      String(checkout.rootMetadata.dev),
      String(checkout.rootMetadata.ino),
      checkout.gitCommonDirectory,
      checkout.gitCommonDirectory,
      String(checkout.gitMetadata.dev),
      String(checkout.gitMetadata.ino),
      recordedAt,
      recordedAt,
    );
};

const insertWorkspace = (database: DatabaseSync): void => {
  database
    .prepare(
      `INSERT INTO workspaces(
        workspace_id, project_id, name, kind, state, revision,
        created_at, updated_at
      ) VALUES (
        'workspace_live_node', 'project_live_node', 'main', 'local-main',
        'ready', 1, ?, ?
      )`,
    )
    .run(recordedAt, recordedAt);
};

const insertCheckout = (database: DatabaseSync, root: string): void => {
  database
    .prepare(
      `INSERT INTO workspace_checkouts(
        checkout_id, workspace_id, repository_id, role, location_id, path,
        path_key, checkout_mode, branch, base_revision, head_revision, dirty,
        ownership_kind, cleanup_policy, state, revision, created_at, updated_at
      ) VALUES (
        'checkout_live_node', 'workspace_live_node', 'repository_live_node',
        'primary', 'location_checkout_live_node', ?, ?, 'canonical', 'main',
        'unborn', 'unborn', 0, 'canonical', 'never', 'ready', 1, ?, ?
      )`,
    )
    .run(root, root, recordedAt, recordedAt);
};

/**
 * Gives the migrated database of `paths` one Project with a canonical checkout
 * of the Git repository at `repositoryRoot`, as a Terminal needs to launch.
 */
export const seedWorkspace = async (
  paths: ResolvedProfilePaths,
  repositoryRoot: string,
): Promise<void> => {
  const checkout = await inspectCheckout(repositoryRoot);
  const database = new DatabaseSync(paths.databasePath);
  configureDatabase(database);
  seedSessionTestProject(database, "project_live_node", {
    name: "Live Node",
    recordedAt,
  });
  insertRepository(database, checkout);
  insertWorkspace(database);
  insertCheckout(database, checkout.root);
  database.close();
};
