import { execFile as execFileCallback } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { Effect, FileSystem, Layer } from "effect";

import { makeExecutionWorktreeGitAdapter } from "../../../execution/index.js";
import { RepositoryInspector } from "../../../project-workspace/repository/index.js";
import { projectWorkspaceRequestDigest } from "../../../project-workspace/storage/index.js";
import type { NodeRuntimeError } from "../../../runtime/errors/index.js";
import type { ProcessResourceLaunchRequest } from "../../../runtime/process/resource/contract/index.js";
import {
  makeTestProcessResourceManager,
  ProcessResourceManager,
  type ProcessResourceManagerService,
} from "../../../runtime/process/resource/index.js";
import {
  nodeDatabaseInternals,
  type NodeDatabaseResource,
} from "../../../storage/database/index.js";
import { grantConnectionToProject } from "../../../testing/connection-access.js";
import type { SessionWorktreeServiceInput } from "../context.js";
import { checkpointAccess } from "../diff.js";
import {
  makeSessionWorktreeService,
  type SessionWorktreeService,
} from "../service.js";
import {
  bubblewrapContainment,
  makeContainedServer,
  makeSessionWorktreeSetupRunner,
  type NodePrivatePaths,
  type SetupContainment,
  setupHiddenFolders,
} from "../setup.js";

const execFile = promisify(execFileCallback);

type TestProcessAdmission = (
  request: ProcessResourceLaunchRequest,
) => Effect.Effect<ProcessResourceLaunchRequest, NodeRuntimeError>;

export const actorId = "actor_local_user";

const gitEnvironment = Object.fromEntries([
  ["GIT_CONFIG_GLOBAL", "/dev/null"],
  ["GIT_CONFIG_NOSYSTEM", "1"],
  ["GIT_TERMINAL_PROMPT", "0"],
  ["HOME", "/var/empty"],
  ["LANG", "C"],
  ["LC_ALL", "C"],
  ["PATH", "/usr/bin:/bin:/usr/sbin:/sbin"],
]);

/** Git for fixtures, isolated from the user's configuration. */
export const runGit = async (
  root: string,
  arguments_: readonly string[],
): Promise<string> => {
  const result = await execFile("/usr/bin/git", ["-C", root, ...arguments_], {
    encoding: "utf8",
    env: gitEnvironment,
  });
  return result.stdout;
};

const commitAll = (repository: string, message: string) =>
  runGit(repository, [
    "-c",
    "user.name=Maia Test",
    "-c",
    "user.email=maia@example.invalid",
    "commit",
    "--quiet",
    "-m",
    message,
  ]);

/** Repository files as path and content pairs. */
export type RepositoryFiles = readonly (readonly [string, string])[];

/** A real repository with committed files and, beside them, ignored ones. */
export const makeRepository = async (input: {
  readonly committed: RepositoryFiles;
  readonly ignored?: RepositoryFiles;
  readonly root: string;
}): Promise<{ readonly head: string; readonly repository: string }> => {
  const repository = join(input.root, "app");
  await mkdir(repository, { mode: 0o700 });
  await runGit(repository, ["init", "--quiet", "--initial-branch=main"]);
  await writeFiles(repository, input.committed);
  await runGit(repository, ["add", "--all"]);
  await commitAll(repository, "fixture");
  await writeFiles(repository, input.ignored ?? []);
  const head = await runGit(repository, ["rev-parse", "HEAD"]);
  return { head: head.trim(), repository };
};

export const writeFiles = async (
  root: string,
  files: RepositoryFiles,
): Promise<void> => {
  await Promise.all(
    files.map(async ([path, content]) => {
      await mkdir(dirname(join(root, path)), { recursive: true });
      await writeFile(join(root, path), content, "utf8");
    }),
  );
};

/** A fixture folder, under `parent`: the host's temporary folder, which a sandbox may mask, unless given. */
export const makeRoot = async (parent: string = tmpdir()): Promise<string> =>
  realpath(await mkdtemp(join(parent, "maia-s5-")));

export const removeRoot = (root: string): Promise<void> =>
  rm(root, { force: true, recursive: true });

const acquireDatabase = (root: string) =>
  Effect.runPromise(
    nodeDatabaseInternals.acquireAtVersion(
      {
        connectionDescriptorPath: join(root, "connection.json"),
        credentialPath: join(root, "auth.token"),
        databasePath: join(root, "maia.sqlite"),
        endpointAddress: join(root, "node.sock"),
        lockPath: join(root, "instance.lock"),
        observabilityPath: join(root, "events.ndjson"),
        profile: "test",
        runtimeDirectory: join(root, "state"),
        stateDirectory: join(root, "state"),
        transport: "unix",
      },
      nodeDatabaseInternals.latestSchemaVersion,
    ),
  );

const registerRepository = async (
  database: NodeDatabaseResource,
  inspector: RepositoryInspector["Service"],
  repository: string,
) => {
  const inspected = await Effect.runPromise(
    inspector.inspect({
      owner: { commandId: "command_fixture_inspect", kind: "git-inspection" },
      rootPath: repository,
    }),
  );
  const parameters = {
    commandId: "command_fixture_register",
    expectedRevision: "0" as const,
    name: "App",
    rootPath: repository,
  };
  return Effect.runPromise(
    database.registerProject({
      actorId,
      inspected,
      parameters,
      requestDigest: projectWorkspaceRequestDigest({
        method: "project.register",
        parameters,
      }),
      verifyRepositoryIdentity: inspector.revalidate(inspected),
    }),
  );
};

const createConnection = async (
  database: NodeDatabaseResource,
  projectId: string,
) => {
  const result = await Effect.runPromise(
    database.executeConnectionRequest(actorId, {
      method: "connection.create",
      parameters: {
        commandId: "command_fixture_connection",
        configRootKind: "maia-managed",
        executor: "codex-cli",
        maxConcurrentSessions: 16,
        name: "coder",
      },
    }),
  );
  if (!("connection" in result)) throw new Error("Connection missing.");
  const { connectionId } = result.connection;
  await Effect.runPromise(
    grantConnectionToProject(database, { actorId, connectionId, projectId }),
  );
  return connectionId;
};

const fileSystemService = Effect.runSync(
  FileSystem.FileSystem.pipe(Effect.provide(NodeFileSystem.layer)),
);

/**
 * A person's confirmation of the Session's setup script, without the preview
 * proof: the receipt and the stored digest are the real ones.
 */
export const confirmSetupScript = async (
  service: SessionWorktreeService,
  sessionId: string,
) => {
  const { previousDigest, script } = await Effect.runPromise(
    service.reviewSetup(sessionId),
  );
  return Effect.runPromise(
    service.approveSetup({
      actorId,
      commandId: `command_confirm_${sessionId}`,
      ...(previousDigest === undefined ? {} : { previousDigest }),
      requestDigest: script.digest,
      sessionId,
      setupDigest: script.digest,
    }),
  );
};

const makeInspector = (manager: ProcessResourceManagerService) =>
  Effect.runPromise(
    RepositoryInspector.pipe(
      Effect.provide(
        RepositoryInspector.layer.pipe(
          Layer.provide(
            Layer.succeed(
              ProcessResourceManager,
              ProcessResourceManager.of(manager),
            ),
          ),
        ),
      ),
    ),
  );

const setupEnvironment = Object.fromEntries([["PATH", "/usr/bin:/bin"]]);

/** The fixture's default: the command runs as given, and a test that wants bubblewrap asks for it. */
const uncontained: SetupContainment = ({ arguments_, executable }) =>
  Effect.succeed({ arguments_, executable });

/** The containment a real Node composes, with `/usr/bin/bwrap`, hiding `hidden`. */
export const bubblewrapHiding = (hidden: readonly string[]): SetupContainment =>
  bubblewrapContainment({
    fileSystem: fileSystemService,
    hidden,
  });

/** A Node that keeps its state, runtime and observability files in one profile folder inside `root`. */
export const nodePathsIn = (root: string): NodePrivatePaths => {
  const profile = join(root, "profile");
  return {
    observabilityPath: join(profile, "events.ndjson"),
    runtimeDirectory: profile,
    stateDirectory: profile,
  };
};

/** The containment a real Node composes, hiding the OS user's home. */
export const bubblewrap: SetupContainment = bubblewrapHiding(
  setupHiddenFolders(nodePathsIn(tmpdir())),
);

const runnerInput = (input: {
  readonly contain?: SetupContainment;
  readonly manager: ProcessResourceManagerService;
}) => ({
  contain: input.contain ?? uncontained,
  environment: setupEnvironment,
  fileSystem: fileSystemService,
  manager: input.manager,
});

/** What the fixture's worktree service runs on. */
const serviceInputOf = (input: {
  readonly contain?: SetupContainment;
  readonly database: NodeDatabaseResource;
  readonly inspector: RepositoryInspector["Service"];
  readonly manager: ProcessResourceManagerService;
  readonly root: string;
}): SessionWorktreeServiceInput => ({
  database: input.database,
  fileSystem: fileSystemService,
  inspector: input.inspector,
  manager: input.manager,
  nodePrivateRoot: join(input.root, "state"),
  pruneDelayMilliseconds: 0,
  serve: makeContainedServer(runnerInput(input)),
  setup: makeSessionWorktreeSetupRunner(runnerInput(input)),
  worktrees: makeExecutionWorktreeGitAdapter(input),
});

type CodingFixtureInput = {
  /** Admits, or fails, each process launch: a fault injected at a real boundary. */
  readonly admitRequest?: TestProcessAdmission;
  readonly committed: RepositoryFiles;
  /** The containment of each setup command; none runs the command as given. */
  readonly contain?: SetupContainment;
  readonly ignored?: RepositoryFiles;
  /** The process manager every launch goes through; the default admits each one. */
  readonly manager?: ProcessResourceManagerService;
  readonly root: string;
};

const testManager = (input: CodingFixtureInput) =>
  makeTestProcessResourceManager(
    input.admitRequest === undefined
      ? undefined
      : { admitRequest: input.admitRequest },
  ).manager;

/**
 * A Node in miniature for coding Sessions: real SQLite, real Git, real
 * worktrees and real processes; `setup: false` leaves Project commands
 * unadmitted, as a Node without that authority does.
 */
export const makeCodingFixture = async (input: CodingFixtureInput) => {
  const { head, repository } = await makeRepository(input);
  const manager = input.manager ?? testManager(input);
  const [inspector, database] = await Promise.all([
    makeInspector(manager),
    acquireDatabase(input.root),
  ]);
  const registered = await registerRepository(database, inspector, repository);
  const serviceInput = serviceInputOf({
    ...input,
    database,
    inspector,
    manager,
  });
  const service = makeSessionWorktreeService(serviceInput);
  return {
    /** The service's checkpoint access, which a test may wrap to inject a fault. */
    checkpointAccess: checkpointAccess(serviceInput),
    connectionId: await createConnection(database, registered.project.id),
    database,
    head,
    inspector,
    projectId: registered.project.id,
    release: () => Effect.runPromise(database.release.pipe(Effect.orDie)),
    repository,
    service,
    workspaceId: registered.workspace.id,
  };
};
