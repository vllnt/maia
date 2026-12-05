import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import type { ProjectRegisterParameters } from "@maiaos/protocol";
import { Effect, FileSystem } from "effect";

import { projectWorkspaceRequestDigest } from "../../project-workspace/storage/index.js";
import { makeTestProcessResourceManager } from "../../runtime/process/resource/index.js";
import {
  nodeDatabaseInternals,
  type NodeDatabaseResource,
} from "../../storage/database/index.js";
import { grantConnectionToProject } from "../../testing/connection-access.js";
import type { DiscoveryRequestServices } from "../application.js";
import {
  makeCodexThreadStore,
  sdkClaudeSessionStore,
} from "../sources/index.js";

import { CODEX_DRIVER_SOURCE, writeGitLayout } from "./fixtures.js";

export const ACTOR_ID = "actor_local_user";

/** A repository and a linked worktree beside it, in Git's own layout. */
const makeRepository = async (root: string) => {
  const repository = join(root, "app");
  const worktree = join(root, "app-feature");
  await writeGitLayout({ repository, worktree });
  return { repository, worktree };
};

const acquireDatabase = (root: string): Promise<NodeDatabaseResource> =>
  Effect.runPromise(
    nodeDatabaseInternals.acquireAtVersion(
      {
        connectionDescriptorPath: join(root, "node", "connection.json"),
        credentialPath: join(root, "node", "auth.token"),
        databasePath: join(root, "node", "maia.sqlite"),
        endpointAddress: join(root, "node", "node.sock"),
        lockPath: join(root, "node", "instance.lock"),
        observabilityPath: join(root, "node", "events.ndjson"),
        profile: "test",
        runtimeDirectory: join(root, "node"),
        stateDirectory: join(root, "node"),
        transport: "unix",
      },
      nodeDatabaseInternals.latestSchemaVersion,
    ),
  );

/**
 * Registers a repository the way `project.register` does once the inspector
 * has read it: fixed identities stand in, as no launch revalidates them.
 */
const registerWith =
  (database: NodeDatabaseResource) => (parameters: ProjectRegisterParameters) =>
    Effect.promise(() => realpath(parameters.rootPath)).pipe(
      Effect.flatMap((rootPath) =>
        database.registerProject({
          actorId: ACTOR_ID,
          inspected: {
            branch: "main",
            dirty: false,
            gitCommonDirectory: join(rootPath, ".git"),
            gitCommonDirectoryIdentity: { device: 1n, inode: 2n },
            headRevision: "c".repeat(40),
            rootIdentity: { device: 1n, inode: 1n },
            rootPath,
          },
          parameters: { ...parameters, rootPath },
          requestDigest: projectWorkspaceRequestDigest({
            method: "project.register",
            parameters,
          }),
          verifyRepositoryIdentity: Effect.void,
        }),
      ),
    );

export type DiscoveryHarness = Awaited<ReturnType<typeof makeDiscoveryHarness>>;

/**
 * A scripted Codex in `root`: the user's own threads come from
 * `root/codex.json`, a Maia-managed account's from its folder.
 */
export const scriptedCodexStore = async (
  root: string,
  fileSystem: FileSystem.FileSystem,
) => {
  await writeFile(join(root, "driver.mjs"), CODEX_DRIVER_SOURCE);
  return makeCodexThreadStore({
    environment: Object.fromEntries([["PATH", process.env.PATH]]),
    fileSystem,
    maiaVersion: "0.0.0",
    manager: makeTestProcessResourceManager().manager,
    resolveExecutable: () =>
      Effect.succeed({
        executable: process.execPath,
        prefixArguments: [
          join(root, "driver.mjs"),
          join(root, "driver.log"),
          join(root, "codex.json"),
        ],
      }),
    temporaryDirectory: join(root, "codex-tmp"),
  });
};

/**
 * A Node database, a Git repository with a worktree, an empty Claude config
 * root and a scripted Codex, all in one temporary directory.
 */
const servicesFor = async (
  root: string,
  database: NodeDatabaseResource,
): Promise<DiscoveryRequestServices> => {
  const fileSystem = await Effect.runPromise(
    FileSystem.FileSystem.pipe(Effect.provide(NodeFileSystem.layer)),
  );
  return {
    claude: sdkClaudeSessionStore,
    claudeConfigRoot: join(root, "claude"),
    codex: await scriptedCodexStore(root, fileSystem),
    database,
    fileSystem,
    processRoot: join(root, "proc"),
    profile: "test",
  };
};

export const makeDiscoveryHarness = async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "maia-discovery-")));
  const { repository, worktree } = await makeRepository(root);
  await mkdir(join(root, "claude"));
  await mkdir(join(root, "proc"));
  await mkdir(join(root, "node"), { mode: 0o700 });
  const database = await acquireDatabase(root);
  const writeCodex = (threads: readonly unknown[], items: unknown = {}) =>
    writeFile(join(root, "codex.json"), JSON.stringify({ items, threads }));
  await writeCodex([]);
  return {
    claudeRoot: join(root, "claude"),
    database,
    /** The fixture host's process table; `writeProcess` adds processes to it. */
    processRoot: join(root, "proc"),
    /** Registers a Project the way `project.register` does. */
    register: registerWith(database),
    release: async () => {
      await Effect.runPromise(database.release);
      await rm(root, { force: true, recursive: true });
    },
    repository,
    root,
    services: await servicesFor(root, database),
    worktree,
    writeCodex,
  };
};

/**
 * Creates a system-default account for one vendor, as `maia connection create`
 * does, and grants it to `projectId` when you pass one.
 */
export const createSystemDefaultConnection = async (
  database: NodeDatabaseResource,
  executor: "claude-code" | "codex-cli",
  projectId?: string,
): Promise<string> => {
  const result = await Effect.runPromise(
    database.executeConnectionRequest(ACTOR_ID, {
      method: "connection.create",
      parameters: {
        commandId: `command_connection_${executor}`,
        configRootKind: "system-default",
        executor,
        maxConcurrentSessions: 2,
        name: executor === "claude-code" ? "claude" : "codex",
      },
    }),
  );
  if (!("connection" in result)) throw new Error("Connection missing.");
  const { connectionId } = result.connection;
  if (projectId !== undefined)
    await Effect.runPromise(
      grantConnectionToProject(database, {
        actorId: ACTOR_ID,
        connectionId,
        projectId,
      }),
    );
  return connectionId;
};
