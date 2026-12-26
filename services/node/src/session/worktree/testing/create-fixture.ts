import { lstat, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { Effect } from "effect";

import type { ExecutorRuntimeService } from "../../../harness/conversation/index.js";
import {
  type FolderProbe,
  makeRepositoryReadoption,
  openOwnedDirectory,
  RepositoryReadoption,
} from "../../../project-workspace/repository/index.js";
import { steerUnsupported } from "../../../testing/fake-runtimes/index.js";
import {
  executeSessionRequest,
  reconcileSessionActivations,
} from "../../application/index.js";
import { turnSendRequestDigest } from "../../turn/storage/index.js";

import { actorId, makeCodingFixture, makeRoot, runGit } from "./fixture.js";

export const roots: string[] = [];

export const releases: (() => Promise<void>)[] = [];

export const fixtureWith = async (
  admitRequest?: Parameters<typeof makeCodingFixture>[0]["admitRequest"],
) => {
  const root = await makeRoot();
  roots.push(root);
  const fixture = await makeCodingFixture({
    committed: [["README.md", "fixture\n"]],
    root,
    ...(admitRequest === undefined ? {} : { admitRequest }),
  });
  releases.push(fixture.release);
  return { ...fixture, root };
};

export type Fixture = Awaited<ReturnType<typeof fixtureWith>>;

/** The handle a test opens on the Node's database file, as far as these helpers use it. */
export type RawDatabase = {
  exec(sql: string): void;
  prepare(sql: string): {
    all(): Record<string, unknown>[];
    run(parameters: Record<string, string>): unknown;
  };
};

const createRequest = (fixture: Fixture, commandId: string) => ({
  method: "session.create" as const,
  parameters: {
    commandId,
    connectionId: fixture.connectionId,
    expectedRevision: "0" as const,
    workspaceId: fixture.workspaceId,
    worktree: { baseRef: "main" },
  },
});

export const create = (
  fixture: Fixture,
  commandId: string,
  beforePersist = Effect.void,
) =>
  Effect.runPromise(
    Effect.result(
      executeSessionRequest(
        {
          database: {
            ...fixture.database,
            createSession: (input) =>
              beforePersist.pipe(
                Effect.andThen(fixture.database.createSession(input)),
              ),
          },
          inspector: fixture.inspector,
          runtime: { maiaVersion: "0", runtimeDirectory: fixture.root },
          worktrees: fixture.service,
        },
        createRequest(fixture, commandId),
      ),
    ),
  );

export const createdSession = async (fixture: Fixture, commandId: string) => {
  const result = await create(fixture, commandId);
  if (result._tag === "Failure") throw result.failure;
  if (result.success.method !== "session.create")
    throw new Error("Not a create.");
  return result.success.session;
};

/** Worktrees Git registers, the repository's own checkout first. */
export const registeredWorktrees = async (fixture: Fixture) => {
  const listed = await runGit(fixture.repository, [
    "worktree",
    "list",
    "--porcelain",
  ]);
  return listed
    .split("\n")
    .filter((line) => line.startsWith("worktree "))
    .map((line) => line.slice("worktree ".length));
};

export const runtime: ExecutorRuntimeService = {
  activateSession: () => Effect.void,
  interruptRunningTurn: () => Effect.die("A fork never interrupts."),
  observeSessions: Effect.succeed([]),
  steerRunningTurn: steerUnsupported,
  stopSession: () => Effect.succeed(true),
  wakeSession: () => Effect.void,
};

export const commitIn = async (
  rootPath: string,
  file: string,
  content: string,
) => {
  await writeFile(join(rootPath, file), content, "utf8");
  await runGit(rootPath, ["add", file]);
  await runGit(rootPath, [
    "-c",
    "user.name=Maia Test",
    "-c",
    "user.email=maia@example.invalid",
    "commit",
    "--quiet",
    "-m",
    `add ${file}`,
  ]);
};

const queuedTurn = async (
  fixture: Fixture,
  sessionId: string,
  text: string,
) => {
  const { database } = fixture;
  const { session } = await Effect.runPromise(database.showSession(sessionId));
  const parameters = {
    commandId: `command_${text.replaceAll(" ", "_")}`,
    expectedRevision: session.revision,
    input: { text, type: "text" as const },
    sessionId,
  };
  const { turn } = await Effect.runPromise(
    database.sendTurn({
      actorId,
      parameters,
      requestDigest: turnSendRequestDigest(parameters),
    }),
  );
  return turn;
};

/** Runs a turn to completion on a started Session, so a fork can stop at it. */
export const completedTurn = async (
  fixture: Fixture,
  sessionId: string,
  text: string,
) => {
  const { database } = fixture;
  const turn = await queuedTurn(fixture, sessionId, text);
  await Effect.runPromise(database.claimNextQueuedTurn(sessionId));
  await Effect.runPromise(
    database.markTurnRunning({
      runtimeTurnId: `runtime_${turn.id}`,
      turnId: turn.id,
    }),
  );
  await Effect.runPromise(
    database.completeTurn({
      responseText: `Answer to ${text}`,
      turnId: turn.id,
    }),
  );
  return turn.id;
};

/** What a reboot that renumbers the volume leaves: every recorded device is the volume's old number. */
export const recordBeforeReboot = (database: RawDatabase): void => {
  database.exec(`
    UPDATE repositories SET
      root_device = CAST(root_device AS INTEGER) + 2,
      git_common_device = CAST(git_common_device AS INTEGER) + 2;
    UPDATE execution_worktree_identities SET
      root_device = CAST(root_device AS INTEGER) + 2,
      git_directory_device = CAST(git_directory_device AS INTEGER) + 2,
      git_common_device = CAST(git_common_device AS INTEGER) + 2;
  `);
};

export const readoptedEvents = (database: RawDatabase) =>
  database
    .prepare(
      "SELECT payload_json AS payload FROM domain_events WHERE event_type = 'node.repository.readopted' ORDER BY rowid",
    )
    .all()
    .map(({ payload }) => JSON.parse(String(payload)) as unknown);

/** The Node's start, up to the Sessions it resumes: it re-adopts renumbered volumes first, reading folders through `probe`. */
export const start = (
  fixture: Fixture,
  probe: FolderProbe = openOwnedDirectory,
) =>
  Effect.runPromise(
    reconcileSessionActivations({
      database: fixture.database,
      inspector: fixture.inspector,
      runtime: { maiaVersion: "0", runtimeDirectory: fixture.root },
    }).pipe(
      Effect.provideService(
        RepositoryReadoption,
        makeRepositoryReadoption(probe),
      ),
    ),
  );

export const identityOf = async (path: string) => {
  const { dev, ino } = await lstat(path, { bigint: true });
  return { device: dev.toString(), inode: ino.toString() };
};

export type WorktreeRow = {
  readonly id: string;
  readonly rootDevice: string;
  readonly state: string;
};

export const worktreeRow = (database: RawDatabase): WorktreeRow => {
  const [row] = database
    .prepare(
      `SELECT workspace_id AS id, root_device AS rootDevice,
        lifecycle_state AS state FROM execution_worktree_identities`,
    )
    .all() as WorktreeRow[];
  if (row === undefined) throw new Error("No Session worktree.");
  return row;
};

export const repositoryDevices = (database: RawDatabase) =>
  database
    .prepare(
      "SELECT repository_id AS id, root_device AS device FROM repositories ORDER BY sequence",
    )
    .all();

/** Registers another repository row of the fixture's Project, as `register` would: its folders and identities. */
export const insertRepository = (
  database: RawDatabase,
  input: {
    readonly common: { readonly device: string; readonly inode: string };
    readonly id: string;
    readonly path: string;
    readonly root: { readonly device: string; readonly inode: string };
  },
): void => {
  database
    .prepare(
      `INSERT INTO repositories (repository_id, project_id, name, location_id,
        root_path, root_path_key, root_device, root_inode,
        git_common_directory, git_common_directory_key, git_common_device,
        git_common_inode, vcs, revision, created_at, updated_at)
       SELECT :id, project_id, :id, :id, :path, :path, :rootDevice,
        :rootInode, :common, :common, :commonDevice, :commonInode, 'git', 1,
        created_at, updated_at
       FROM repositories ORDER BY sequence LIMIT 1`,
    )
    .run({
      common: join(input.path, ".git"),
      commonDevice: input.common.device,
      commonInode: input.common.inode,
      id: input.id,
      path: input.path,
      rootDevice: input.root.device,
      rootInode: input.root.inode,
    });
};
