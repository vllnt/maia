import {
  lstat,
  mkdir,
  readdir,
  readFile,
  rename,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { EXECUTOR_IDS } from "@maiaos/protocol";
import { Effect } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { ExecutorRuntimeService } from "../../harness/conversation/index.js";
import { makeExecutorRegistry } from "../../harness/registry/index.js";
import {
  type FolderProbe,
  makeRepositoryReadoption,
  openOwnedDirectory,
  type Readoption,
  RepositoryReadoption,
} from "../../project-workspace/repository/index.js";
import {
  listRecordedRepositories,
  readoptRenumberedVolumes,
} from "../../project-workspace/storage/index.js";
import { makeNodeRuntimeError } from "../../runtime/errors/index.js";
import type { ProcessResourceLaunchRequest } from "../../runtime/process/resource/contract/index.js";
import { verifyProcessLaunchAuthority } from "../../runtime/process/resource/launch/index.js";
import {
  inImmediateTransaction,
  storeConnection,
} from "../../storage/transaction/index.js";
import { readLiveTerminalLaunchContext } from "../../terminal/storage/live/index.js";
import {
  steerUnsupported,
  testRegistration,
} from "../../testing/executor-registry.js";
import { appendNodeStarted } from "../../webhooks/index.js";
import {
  executeSessionRequest,
  reconcileSessionActivations,
} from "../application/index.js";
import { sessionStartRequestDigest } from "../storage/record/index.js";
import { turnSendRequestDigest } from "../turn/storage/index.js";

import {
  actorId,
  makeCodingFixture,
  makeRoot,
  removeRoot,
  runGit,
} from "./testing/fixture.js";

vi.setConfig({ testTimeout: 30_000 });

const roots: string[] = [];
const releases: (() => Promise<void>)[] = [];

afterEach(async () => {
  await Promise.all(releases.splice(0).map((release) => release()));
  await Promise.all(roots.splice(0).map(removeRoot));
});

const MANAGED_ROOT = "/.maia-worktrees/";

/**
 * Fails the next `count` Git launches that match, before they start, as
 * an inspection at capacity did: a fault at the real process boundary.
 */
const failNext = (
  count: number,
  matches: (request: ProcessResourceLaunchRequest) => boolean,
) => {
  let remaining = count;
  return (request: ProcessResourceLaunchRequest) => {
    if (remaining === 0 || !matches(request)) return Effect.succeed(request);
    remaining -= 1;
    return Effect.fail(
      makeNodeRuntimeError(
        "repository_unavailable",
        "Repository inspection is at capacity.",
        true,
      ),
    );
  };
};

/**
 * Inspections a failed create runs in its new worktree: the one confirming
 * `git worktree add`, then the one of the create's own reconciliation.
 */
const CONFIRM_THEN_RECONCILE = 2;

/** Git run inside a new worktree: the inspection that confirms it. */
const inWorktree = (request: ProcessResourceLaunchRequest): boolean =>
  (request.workingDirectory ?? "").includes(MANAGED_ROOT);

const worktreeAdd = (request: ProcessResourceLaunchRequest): boolean =>
  request.arguments_.includes("worktree") && request.arguments_.includes("add");

const fixtureWith = async (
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

type Fixture = Awaited<ReturnType<typeof fixtureWith>>;

const create = (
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
        {
          method: "session.create",
          parameters: {
            commandId,
            connectionId: fixture.connectionId,
            expectedRevision: "0",
            workspaceId: fixture.workspaceId,
            worktree: { baseRef: "main" },
          },
        },
      ),
    ),
  );

const createdSession = async (fixture: Fixture, commandId: string) => {
  const result = await create(fixture, commandId);
  if (result._tag === "Failure") throw result.failure;
  if (result.success.method !== "session.create")
    throw new Error("Not a create.");
  return result.success.session;
};

/** Worktrees Git registers, the repository's own checkout first. */
const registeredWorktrees = async (fixture: Fixture) => {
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

/** Folders under the Maia-managed root, whether Git knows them or not. */
const managedFolders = async (fixture: Fixture) =>
  readdir(join(fixture.repository, "..", ".maia-worktrees")).catch(() => []);

describe("coding Session creation under load", () => {
  it.each(["before provisioning", "before Session commit"])(
    "leaves no coding checkout when archive commits %s",
    async (timing) => {
      let adds = 0;
      const fixture = await fixtureWith((request) => {
        if (worktreeAdd(request)) adds += 1;
        return Effect.succeed(request);
      });
      using database = new DatabaseSync(join(fixture.root, "maia.sqlite"));
      const archive = Effect.sync(() => {
        database
          .prepare(
            "UPDATE projects SET archived_at = updated_at WHERE project_id = ?",
          )
          .run(fixture.projectId);
      });
      const before = timing === "before provisioning";
      if (before) await Effect.runPromise(archive);
      const failed = await create(
        fixture,
        "command_archived_worktree",
        before ? Effect.void : archive,
      );
      expect(failed).toMatchObject({
        failure: {
          code: "storage_conflict",
          message: expect.stringContaining("Project is archived"),
        },
      });
      const source = await Effect.runPromise(
        fixture.database.sessionWorktrees.readSource(fixture.workspaceId),
      );
      expect(source.rootPath).toBe(fixture.repository);
      expect(adds).toBe(before ? 0 : 1);
      expect(await registeredWorktrees(fixture)).toEqual([fixture.repository]);
      expect(await managedFolders(fixture)).toEqual([]);
      expect(
        database
          .prepare(
            "SELECT workspace_id FROM workspaces WHERE project_id = ? AND kind = 'git-worktree' AND state = 'ready'",
          )
          .all(fixture.projectId),
      ).toEqual([]);
    },
  );

  it("creates a burst of 16 coding Sessions in one Project at once", async () => {
    const fixture = await fixtureWith();
    const sessions = await Promise.all(
      Array.from({ length: 16 }, (_, index) =>
        createdSession(fixture, `command_burst_${String(index)}`),
      ),
    );
    const workspaces = new Set(sessions.map((session) => session.workspaceId));
    expect(workspaces.size).toBe(16);
    expect(await registeredWorktrees(fixture)).toHaveLength(17);
    expect(await managedFolders(fixture)).toHaveLength(16);
  });

  it("completes an unknown worktree outcome on a retry with the same command ID", async () => {
    const fixture = await fixtureWith(
      failNext(CONFIRM_THEN_RECONCILE, inWorktree),
    );
    const first = await create(fixture, "command_retry");
    expect(first._tag).toBe("Failure");
    if (first._tag === "Failure")
      expect(first.failure).toMatchObject({
        code: "outcome_unknown",
        retryable: true,
      });
    expect(await managedFolders(fixture)).toHaveLength(1);

    const session = await createdSession(fixture, "command_retry");
    const [folder] = await managedFolders(fixture);
    expect(await registeredWorktrees(fixture)).toEqual([
      fixture.repository,
      expect.stringContaining(`${MANAGED_ROOT}${folder ?? ""}`),
    ]);
    expect(session.worktree?.branch).toBe(`maia/${session.workspaceId}`);
    const replay = await createdSession(fixture, "command_retry");
    expect(replay.id).toBe(session.id);
  });

  it("keeps the worktree of a create whose confirmation failed once, with no orphan", async () => {
    const fixture = await fixtureWith(failNext(1, inWorktree));
    const session = await createdSession(fixture, "command_absorbed");
    expect(await registeredWorktrees(fixture)).toHaveLength(2);
    expect(await managedFolders(fixture)).toHaveLength(1);
    expect(session.worktree?.state).toBe("active");
  });

  it("fails definitely, leaving nothing behind, when the worktree was never added", async () => {
    const fixture = await fixtureWith(failNext(1, worktreeAdd));
    const failed = await create(fixture, "command_never_added");
    expect(failed._tag).toBe("Failure");
    if (failed._tag === "Failure")
      expect(failed.failure).toMatchObject({
        code: "storage_conflict",
        message: "The coding Session worktree was not created: git_failed.",
      });
    expect(await registeredWorktrees(fixture)).toHaveLength(1);
    expect(await managedFolders(fixture)).toHaveLength(0);
    expect(
      await runGit(fixture.repository, ["branch", "--list", "maia/*"]),
    ).toBe("");
    const fresh = await createdSession(fixture, "command_new_id");
    expect(fresh.worktree?.state).toBe("active");
  });
});

const runtime: ExecutorRuntimeService = {
  activateSession: () => Effect.void,
  interruptRunningTurn: () => Effect.die("A fork never interrupts."),
  observeSessions: Effect.succeed([]),
  steerRunningTurn: steerUnsupported,
  stopSession: () => Effect.succeed(true),
  wakeSession: () => Effect.void,
};

const commitIn = async (rootPath: string, file: string, content: string) => {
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

/** Runs a turn to completion on a started Session, so a fork can stop at it. */
const completedTurn = async (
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

/** A started coding Session with two completed turns, committed work and an uncommitted file. */
const forkable = async () => {
  const fixture = await fixtureWith();
  const services = {
    database: fixture.database,
    executors: await Effect.runPromise(
      makeExecutorRegistry([testRegistration(EXECUTOR_IDS.codex, runtime)]),
    ),
    inspector: fixture.inspector,
    runtime: { maiaVersion: "0", runtimeDirectory: fixture.root },
    worktrees: fixture.service,
  };
  const created = await Effect.runPromise(
    executeSessionRequest(services, {
      method: "session.create",
      parameters: {
        commandId: "command_source",
        connectionId: fixture.connectionId,
        expectedRevision: "0",
        workspaceId: fixture.workspaceId,
        worktree: { baseRef: "main" },
      },
    }),
  );
  if (created.method !== "session.create") throw new Error("Not a create.");
  const sessionId = created.session.id;
  const start = { commandId: "command_start", expectedRevision: "1" };
  await Effect.runPromise(
    fixture.database.startSession({
      actorId,
      parameters: { ...start, sessionId },
      requestDigest: sessionStartRequestDigest({ ...start, sessionId }),
    }),
  );
  await Effect.runPromise(
    fixture.database.claimQueuedSessionActivation(sessionId),
  );
  await Effect.runPromise(
    fixture.database.completeSessionActivation({
      executableVersion: "0.147.0",
      runtimeSessionId: "runtime_session_source",
      runtimeThreadId: "runtime_thread_source",
      sessionId,
    }),
  );
  const first = await completedTurn(fixture, sessionId, "ask one");
  const second = await completedTurn(fixture, sessionId, "ask two");
  const identity = await Effect.runPromise(
    fixture.database.readExecutionWorktreeIdentity(created.session.workspaceId),
  );
  await commitIn(identity.rootPath, "feature.txt", "committed work\n");
  await writeFile(
    join(identity.rootPath, "scratch.txt"),
    "uncommitted\n",
    "utf8",
  );
  return {
    ...fixture,
    rootPath: identity.rootPath,
    services,
    sessionId,
    turns: [first, second] as const,
  };
};

type Forkable = Awaited<ReturnType<typeof forkable>>;

const previewFork = (
  { services, sessionId }: Forkable,
  input: {
    readonly commandId?: string;
    readonly rerun?: { readonly text?: string };
    readonly turnId?: string;
  } = {},
) =>
  Effect.runPromise(
    Effect.result(
      executeSessionRequest(services, {
        method: "session.fork.preview",
        parameters: {
          commandId: input.commandId ?? "command_fork",
          sessionId,
          ...(input.rerun === undefined ? {} : { rerun: input.rerun }),
          ...(input.turnId === undefined ? {} : { turnId: input.turnId }),
        },
      }),
    ),
  );

const previewed = async (fixture: Forkable) => {
  const result = await previewFork(fixture);
  if (result._tag === "Failure") throw result.failure;
  if (result.success.method !== "session.fork.preview")
    throw new Error("Not a preview.");
  return result.success;
};

const previewRefusal = async (fixture: Forkable, turnId: string) => {
  const result = await previewFork(fixture, { turnId });
  if (result._tag === "Success") throw new Error("A refusal was expected.");
  return result.failure;
};

type Previewed = Awaited<ReturnType<typeof previewed>>;

const confirmation = (minted: Previewed) => ({
  checkpoint: minted.checkpoint ?? "",
  commandId: minted.commandId,
  expectedRevision: minted.expectedRevision,
  inputDigest: minted.inputDigest,
  proof: minted.proof,
  sessionId: minted.sessionId,
  turnId: minted.turnId,
  validUntil: minted.validUntil,
});

const confirmFork = (
  { services }: Forkable,
  parameters: ReturnType<typeof confirmation>,
) =>
  Effect.runPromise(
    Effect.result(
      executeSessionRequest(services, {
        method: "session.fork.confirm",
        parameters,
      }),
    ),
  );

const confirmed = async (
  fixture: Forkable,
  parameters: ReturnType<typeof confirmation>,
) => {
  const result = await confirmFork(fixture, parameters);
  if (result._tag === "Failure") throw result.failure;
  if (result.success.method !== "session.fork.confirm")
    throw new Error("Not a fork.");
  return result.success;
};

const confirmRefusal = async (
  fixture: Forkable,
  parameters: ReturnType<typeof confirmation>,
) => {
  const result = await confirmFork(fixture, parameters);
  if (result._tag === "Success") throw new Error("A refusal was expected.");
  return result.failure;
};

const branchTip = async (rootPath: string) => {
  const output = await runGit(rootPath, ["rev-parse", "HEAD"]);
  return output.trim();
};

const maiaBranches = async (fixture: Forkable) => {
  const output = await runGit(fixture.repository, [
    "branch",
    "--list",
    "maia/*",
  ]);
  return output
    .trim()
    .split("\n")
    .map((line) => line.replace(/^[*+ ]+/u, ""));
};

/** Everything a fork must leave as it found it on the source Session. */
const sourceState = async (fixture: Forkable) => ({
  branchTip: await branchTip(fixture.rootPath),
  committed: await readFile(join(fixture.rootPath, "feature.txt"), "utf8"),
  history: await runGit(fixture.rootPath, ["log", "--format=%H %s"]),
  scratch: await readFile(join(fixture.rootPath, "scratch.txt"), "utf8"),
  session: await Effect.runPromise(
    fixture.database.showSession(fixture.sessionId),
  ),
  status: await runGit(fixture.rootPath, ["status", "--porcelain"]),
});

describe("forking a coding Session", () => {
  it("previews the checkpoint and creates nothing", async () => {
    const fixture = await forkable();
    const tip = await branchTip(fixture.rootPath);
    const trees = await registeredWorktrees(fixture);
    const branches = await maiaBranches(fixture);

    const minted = await previewed(fixture);

    expect(minted).toMatchObject({
      checkpoint: tip,
      path: "context-handoff",
      turnId: fixture.turns[1],
    });
    expect(await registeredWorktrees(fixture)).toEqual(trees);
    expect(await maiaBranches(fixture)).toEqual(branches);
  });

  it("gives the fork its own worktree on a new branch at the checkpoint and leaves the source untouched", async () => {
    const fixture = await forkable();
    const before = await sourceState(fixture);
    const minted = await previewed(fixture);

    const forked = await confirmed(fixture, confirmation(minted));

    const { id, labels, workspaceId, worktree } = forked.session;
    expect(worktree).toMatchObject({
      baseRevision: minted.checkpoint,
      state: "active",
    });
    expect(worktree?.branch).not.toBe(before.session.session.worktree?.branch);
    expect(workspaceId).not.toBe(before.session.session.workspaceId);
    const records = await Effect.runPromise(
      Effect.all([
        fixture.database.sessionWorktrees.read(id),
        fixture.database.sessionWorktrees.read(fixture.sessionId),
      ]),
    );
    expect(records[0]?.sourceWorkspaceId).toBe(records[1]?.sourceWorkspaceId);
    expect(records[0]?.sourceWorkspaceId).not.toBe(
      before.session.session.workspaceId,
    );
    const forkIdentity = await Effect.runPromise(
      fixture.database.readExecutionWorktreeIdentity(workspaceId),
    );
    expect(forkIdentity.rootPath).not.toBe(fixture.rootPath);
    expect(
      await readFile(join(forkIdentity.rootPath, "feature.txt"), "utf8"),
    ).toBe("committed work\n");
    expect(await branchTip(forkIdentity.rootPath)).toBe(minted.checkpoint);
    expect(await runGit(forkIdentity.rootPath, ["log", "--format=%H %s"])).toBe(
      before.history,
    );
    expect(await runGit(forkIdentity.rootPath, ["status", "--porcelain"])).toBe(
      "",
    );
    expect(forked.handoff).toBeUndefined();
    expect(labels).toMatchObject({
      ["fork-of"]: fixture.sessionId,
      ["fork-turn"]: fixture.turns[1],
    });
    expect(await registeredWorktrees(fixture)).toHaveLength(3);
    expect(await sourceState(fixture)).toEqual(before);
  });

  it("replays the same receipt and Session for the same command, after the source moved on", async () => {
    const fixture = await forkable();
    const parameters = confirmation(await previewed(fixture));
    const first = await confirmed(fixture, parameters);
    await commitIn(fixture.rootPath, "later.txt", "later\n");

    const retried = await confirmed(fixture, parameters);

    expect(retried).toMatchObject({
      delivery: "duplicate",
      receipt: { receiptId: first.receipt.receiptId },
    });
    expect(retried.session.id).toBe(first.session.id);
    expect(await registeredWorktrees(fixture)).toHaveLength(3);
  });

  it("refuses a confirmation after the source branch moved, creating no worktree", async () => {
    const fixture = await forkable();
    const parameters = confirmation(await previewed(fixture));
    await commitIn(fixture.rootPath, "later.txt", "later\n");
    const trees = await registeredWorktrees(fixture);

    const failure = await confirmRefusal(fixture, parameters);

    expect(failure).toMatchObject({
      code: "storage_conflict",
      message: "The Session's worktree changed since the fork preview.",
      retryable: true,
    });
    expect(await registeredWorktrees(fixture)).toEqual(trees);
    expect(await maiaBranches(fixture)).toHaveLength(1);
  });

  it("refuses the moved branch tip under the old preview's proof, by the digest", async () => {
    const fixture = await forkable();
    const minted = confirmation(await previewed(fixture));
    await commitIn(fixture.rootPath, "later.txt", "later\n");
    const moved = await branchTip(fixture.rootPath);
    expect(moved).not.toBe(minted.checkpoint);
    const trees = await registeredWorktrees(fixture);

    // The tip is current, so the freshness check alone would let it through.
    const failure = await confirmRefusal(fixture, {
      ...minted,
      checkpoint: moved,
    });

    expect(failure).toMatchObject({
      code: "storage_conflict",
      message:
        "The fork confirmation no longer matches its preview or has expired.",
      retryable: false,
    });
    expect(await registeredWorktrees(fixture)).toEqual(trees);
    expect(await maiaBranches(fixture)).toHaveLength(1);
  });

  it("refuses a checkpoint the preview did not mint", async () => {
    const fixture = await forkable();
    const minted = confirmation(await previewed(fixture));

    const failure = await confirmRefusal(fixture, {
      ...minted,
      checkpoint: "0".repeat(40),
    });

    expect(failure.code).toBe("storage_conflict");
    expect(await registeredWorktrees(fixture)).toHaveLength(2);
  });

  it("refuses a fork at a turn the Session lacks and at an earlier turn, which no worktree state backs", async () => {
    const fixture = await forkable();
    const trees = await registeredWorktrees(fixture);

    const absent = await previewRefusal(fixture, "turn_absent");
    const earlier = await previewRefusal(fixture, fixture.turns[0]);

    expect(absent).toMatchObject({ code: "resource_not_found" });
    expect(earlier).toMatchObject({
      code: "command_not_implemented",
      message: expect.stringContaining("forks at its newest turn"),
    });
    expect(await registeredWorktrees(fixture)).toEqual(trees);
  });

  it("refuses to rerun any turn, which needs the tree from before it", async () => {
    const fixture = await forkable();
    const results = await Promise.all(
      [{}, { text: "edited" }].map((rerun) =>
        previewFork(fixture, { rerun, turnId: fixture.turns[1] }),
      ),
    );

    const refusal = {
      _tag: "Failure",
      failure: {
        code: "command_not_implemented",
        message:
          "A coding Session cannot rerun a turn: its worktree keeps no state from before it. Fork it at its newest turn instead.",
      },
    };
    expect(results).toMatchObject([refusal, refusal]);
  });
});

/** A coding Session create's refusal code, or its method once it succeeds. */
const createdOrRefused = (fixture: Fixture, commandId: string) =>
  create(fixture, commandId).then((result) =>
    result._tag === "Failure" ? result.failure.code : result.success.method,
  );

/** What a Terminal launch in `workspaceId` checks at the process boundary: its refusal code, or none. */
const terminalLaunch = (database: DatabaseSync, workspaceId: string) => {
  const context = readLiveTerminalLaunchContext(database, workspaceId);
  return Effect.runPromise(
    Effect.result(
      verifyProcessLaunchAuthority({
        arguments_: [],
        environment: {},
        executable: "/bin/sh",
        limits: {
          maximumCpuTimeMilliseconds: 1000,
          maximumMemoryBytes: 1024 * 1024,
          maximumProcessCount: 1,
          maximumWallTimeMilliseconds: 1000,
        },
        owner: {
          commandId: "command_terminal_launch",
          kind: "interactive-terminal",
          terminalId: "terminal_01",
          workspaceId,
        },
        repositoryAuthority: {
          gitCommonDevice: context.gitCommonDirectoryIdentity.device.toString(),
          gitCommonDirectory: context.gitCommonDirectory,
          gitCommonInode: context.gitCommonDirectoryIdentity.inode.toString(),
          rootDevice: context.rootIdentity.device.toString(),
          rootInode: context.rootIdentity.inode.toString(),
          rootPath: context.rootPath,
        },
        selectedTier: "local_user_interactive_terminal",
        standardInput: "ignore",
        streamLimits: {
          maximumDataChunkBytes: 1024,
          maximumPendingInputBytes: 1024,
          maximumPendingOutputBytes: 1024,
        },
        workingDirectory: context.rootPath,
      }),
    ),
  ).then((result) =>
    result._tag === "Failure" ? result.failure.code : "admitted",
  );
};

/** What a reboot that renumbers the volume leaves: every recorded device is the volume's old number. */
const recordBeforeReboot = (database: DatabaseSync): void => {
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

const readoptedEvents = (database: DatabaseSync) =>
  database
    .prepare(
      "SELECT payload_json AS payload FROM domain_events WHERE event_type = 'node.repository.readopted' ORDER BY rowid",
    )
    .all()
    .map(({ payload }) => JSON.parse(String(payload)) as unknown);

/** The Node's start, up to the Sessions it resumes: it re-adopts renumbered volumes first, reading folders through `probe`. */
const start = (fixture: Fixture, probe: FolderProbe = openOwnedDirectory) =>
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

const identityOf = async (path: string) => {
  const { dev, ino } = await lstat(path, { bigint: true });
  return { device: dev.toString(), inode: ino.toString() };
};

type WorktreeRow = {
  readonly id: string;
  readonly rootDevice: string;
  readonly state: string;
};

const worktreeRow = (database: DatabaseSync): WorktreeRow => {
  const [row] = database
    .prepare(
      `SELECT workspace_id AS id, root_device AS rootDevice,
        lifecycle_state AS state FROM execution_worktree_identities`,
    )
    .all() as WorktreeRow[];
  if (row === undefined) throw new Error("No Session worktree.");
  return row;
};

const repositoryDevices = (database: DatabaseSync) =>
  database
    .prepare(
      "SELECT repository_id AS id, root_device AS device FROM repositories ORDER BY sequence",
    )
    .all();

/** Registers another repository row of the fixture's Project, as `register` would: its folders and identities. */
const insertRepository = (
  database: DatabaseSync,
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

describe("a volume a reboot renumbered", () => {
  it("re-adopts the Project and its Session worktree at the Node's start, so Session create and a Terminal launch work again", async () => {
    const fixture = await fixtureWith();
    expect(await createdOrRefused(fixture, "command_before_reboot")).toBe(
      "session.create",
    );
    using database = new DatabaseSync(join(fixture.root, "maia.sqlite"));
    const worktree = worktreeRow(database);
    const [repository] = repositoryDevices(database);
    recordBeforeReboot(database);

    expect(await createdOrRefused(fixture, "command_stuck")).toBe(
      "repository_invalid",
    );
    expect(await terminalLaunch(database, fixture.workspaceId)).toBe(
      "repository_invalid",
    );
    expect(await terminalLaunch(database, worktree.id)).toBe(
      "repository_invalid",
    );

    await start(fixture);
    expect(await createdOrRefused(fixture, "command_after_reboot")).toBe(
      "session.create",
    );
    expect(await terminalLaunch(database, fixture.workspaceId)).toBe(
      "admitted",
    );
    expect(await terminalLaunch(database, worktree.id)).toBe("admitted");
    const root = await identityOf(fixture.repository);
    const common = await identityOf(join(fixture.repository, ".git"));
    const fromDevice = String(BigInt(root.device) + 2n);
    expect(readoptedEvents(database)).toEqual([
      {
        fromDevice,
        gitCommonInode: common.inode,
        rootInode: root.inode,
        subject: "repository",
        subjectId: repository?.id,
        toDevice: root.device,
      },
      expect.objectContaining({
        fromDevice,
        gitCommonInode: common.inode,
        gitDirectoryInode: expect.any(String),
        subject: "worktree",
        toDevice: root.device,
      }),
    ]);
    await start(fixture);
    expect(readoptedEvents(database)).toHaveLength(2);
  });

  it("makes ready again a Session worktree that read as moved only because of the renumbering, and leaves a removed one as it was", async () => {
    const fixture = await fixtureWith();
    await createdSession(fixture, "command_moved");
    using database = new DatabaseSync(join(fixture.root, "maia.sqlite"));
    recordBeforeReboot(database);
    database.exec(
      "UPDATE execution_worktree_identities SET lifecycle_state = 'moved'",
    );

    await start(fixture);
    expect(worktreeRow(database).state).toBe("ready");
    expect(readoptedEvents(database)).toEqual([
      expect.objectContaining({ subject: "repository" }),
      expect.objectContaining({ previousState: "moved", subject: "worktree" }),
    ]);

    recordBeforeReboot(database);
    database.exec(
      "UPDATE execution_worktree_identities SET lifecycle_state = 'removed'",
    );
    const removed = worktreeRow(database);
    await start(fixture);
    expect(worktreeRow(database)).toEqual(removed);
    expect(readoptedEvents(database).slice(2)).toEqual([
      expect.objectContaining({ subject: "repository" }),
    ]);
  });

  it("still reports the crash of the run before when the start re-adopts a volume first", async () => {
    const fixture = await fixtureWith();
    using database = new DatabaseSync(join(fixture.root, "maia.sqlite"));
    // The run before started and never wrote node.stopping: it crashed.
    inImmediateTransaction(database, () => {
      appendNodeStarted(database, "2026-12-16T00:00:00.000Z");
    });
    recordBeforeReboot(database);

    await start(fixture);
    inImmediateTransaction(database, () => {
      appendNodeStarted(database, "2026-12-16T00:01:00.000Z");
    });
    expect(readoptedEvents(database)).toHaveLength(1);
    const [started] = database
      .prepare(
        "SELECT payload_json AS payload FROM domain_events WHERE event_type = 'node.started' ORDER BY rowid DESC LIMIT 1",
      )
      .all();
    expect(JSON.parse(String(started?.payload))).toEqual({
      previousShutdown: "unclean",
    });
  });

  it("re-adopts every other repository when one would collide with a recorded identity, and keeps that one as it was", async () => {
    const fixture = await fixtureWith();
    const other = join(fixture.root, "other");
    await mkdir(other, { mode: 0o700 });
    await runGit(other, ["init", "--quiet"]);
    using database = new DatabaseSync(join(fixture.root, "maia.sqlite"));
    insertRepository(database, {
      common: await identityOf(join(other, ".git")),
      id: "repository_other",
      path: other,
      root: await identityOf(other),
    });
    recordBeforeReboot(database);
    const before = repositoryDevices(database);
    // A row recorded on the volume's new number, with the Project root's inode.
    insertRepository(database, {
      common: { device: "1", inode: "1" },
      id: "repository_gone",
      path: join(fixture.root, "gone"),
      root: await identityOf(fixture.repository),
    });

    await start(fixture);
    expect(readoptedEvents(database)).toEqual([
      expect.objectContaining({ subjectId: "repository_other" }),
    ]);
    const { device } = await identityOf(other);
    expect(repositoryDevices(database).slice(0, 2)).toEqual([
      before[0],
      { device, id: "repository_other" },
    ]);
  });

  it("re-adopts nothing of a Project whose root is another folder now, not even a Session worktree whose own folders kept their inodes", async () => {
    const fixture = await fixtureWith();
    await createdSession(fixture, "command_replaced");
    using database = new DatabaseSync(join(fixture.root, "maia.sqlite"));
    const worktree = worktreeRow(database);
    recordBeforeReboot(database);
    const old = `${fixture.repository}-old`;
    await rename(fixture.repository, old);
    await mkdir(fixture.repository, { mode: 0o700 });
    await rename(join(old, ".git"), join(fixture.repository, ".git"));
    // A record made after the root's birth: the inode alone refuses this root.
    database.exec(
      "UPDATE repositories SET created_at = '2999-01-01T00:00:00.000Z'",
    );

    await start(fixture);
    expect(readoptedEvents(database)).toEqual([]);
    expect(await terminalLaunch(database, worktree.id)).toBe(
      "repository_invalid",
    );
  });

  it("re-adopts nothing for a root a link replaced, or reached through a linked parent folder, and every check still refuses it", async () => {
    const fixture = await fixtureWith();
    using database = new DatabaseSync(join(fixture.root, "maia.sqlite"));
    recordBeforeReboot(database);
    const moved = `${fixture.repository}-moved`;
    await rename(fixture.repository, moved);
    await symlink(moved, fixture.repository, "dir");

    await start(fixture);
    expect(await createdOrRefused(fixture, "command_swapped")).toBe(
      "repository_invalid",
    );
    expect(await terminalLaunch(database, fixture.workspaceId)).toBe(
      "repository_invalid",
    );
    expect(readoptedEvents(database)).toEqual([]);

    await unlink(fixture.repository);
    await rename(moved, fixture.repository);
    const real = `${fixture.root}-real`;
    roots.push(real);
    await rename(fixture.root, real);
    await symlink(real, fixture.root, "dir");
    await start(fixture);
    expect(readoptedEvents(database)).toEqual([]);
  });

  it("re-adopts nothing for a root born after the Node recorded it", async () => {
    const fixture = await fixtureWith();
    using database = new DatabaseSync(join(fixture.root, "maia.sqlite"));
    recordBeforeReboot(database);
    database.exec(
      "UPDATE repositories SET created_at = '2000-01-01T00:00:00.000Z'",
    );

    await start(fixture);
    expect(readoptedEvents(database)).toEqual([]);
  });

  it("proves no renumbering for folders the Node recorded on different devices, and leaves out a worktree that does not prove its own", async () => {
    const fixture = await fixtureWith();
    await createdSession(fixture, "command_devices");
    using database = new DatabaseSync(join(fixture.root, "maia.sqlite"));
    recordBeforeReboot(database);
    const prove = () =>
      Effect.runPromise(
        Effect.gen(function* () {
          const proof = yield* RepositoryReadoption;
          return yield* proof.prove(
            listRecordedRepositories(storeConnection(database)).recorded,
          );
        }),
      );
    database.exec(`UPDATE execution_worktree_identities
      SET git_directory_device = CAST(git_directory_device AS INTEGER) + 1`);
    expect(await prove()).toEqual([
      {
        kind: "readopt",
        readoption: expect.objectContaining({ worktrees: [] }),
      },
    ]);

    database.exec(`UPDATE repositories
      SET git_common_device = CAST(git_common_device AS INTEGER) + 1`);
    expect(await prove()).toEqual([
      expect.objectContaining({ kind: "refused", reason: "unproven" }),
    ]);
  });

  it("moves nothing and records no event for a repository whose row changed after the proof", async () => {
    const fixture = await fixtureWith();
    using database = new DatabaseSync(join(fixture.root, "maia.sqlite"));
    recordBeforeReboot(database);
    const [recorded] = listRecordedRepositories(
      storeConnection(database),
    ).recorded;
    if (recorded === undefined) throw new Error("No repository.");
    const stale: Readoption = {
      from: recorded.rootIdentity.device,
      repository: {
        ...recorded,
        rootIdentity: { ...recorded.rootIdentity, inode: 1n },
      },
      to: recorded.rootIdentity.device - 2n,
      worktrees: [],
    };

    expect(
      await Effect.runPromise(
        fixture.database.readoptRenumberedVolumes.pipe(
          Effect.provideService(RepositoryReadoption, {
            prove: () =>
              Effect.succeed([{ kind: "readopt", readoption: stale }]),
          }),
        ),
      ),
    ).toBe(0);
    expect(readoptedEvents(database)).toEqual([]);
  });

  it("starts with a repository whose recorded time does not read, keeps that one as it was and re-adopts the others", async () => {
    const fixture = await fixtureWith();
    const other = join(fixture.root, "other");
    await mkdir(other, { mode: 0o700 });
    await runGit(other, ["init", "--quiet"]);
    using database = new DatabaseSync(join(fixture.root, "maia.sqlite"));
    insertRepository(database, {
      common: await identityOf(join(other, ".git")),
      id: "repository_other",
      path: other,
      root: await identityOf(other),
    });
    recordBeforeReboot(database);
    const [corrupt] = repositoryDevices(database);
    database
      .prepare(
        "UPDATE repositories SET created_at = 'not a time' WHERE repository_id = ?",
      )
      .run(String(corrupt?.id));

    await start(fixture);
    expect(
      listRecordedRepositories(storeConnection(database)).unreadable,
    ).toEqual([corrupt?.id]);
    expect(readoptedEvents(database)).toEqual([
      expect.objectContaining({ subjectId: "repository_other" }),
    ]);
    const { device } = await identityOf(other);
    expect(repositoryDevices(database)).toEqual([
      corrupt,
      { device, id: "repository_other" },
    ]);
  });

  it("probes a volume that never answers once, refuses its repositories and still re-adopts the others", async () => {
    const fixture = await fixtureWith();
    using database = new DatabaseSync(join(fixture.root, "maia.sqlite"));
    recordBeforeReboot(database);
    const hung = join(fixture.root, "hung");
    const volume = await identityOf(fixture.root);
    const device = String(BigInt(volume.device) + 5n);
    [
      ["one", 901],
      ["two", 903],
    ].forEach(([name, inode]) => {
      insertRepository(database, {
        common: { device, inode: String(Number(inode) + 1) },
        id: `repository_${String(name)}`,
        path: join(hung, String(name)),
        root: { device, inode: String(inode) },
      });
    });
    let hungProbes = 0;

    await start(fixture, (path) => {
      if (!path.startsWith(hung)) return openOwnedDirectory(path);
      hungProbes += 1;
      return Effect.never;
    });
    expect(hungProbes).toBe(1);
    expect(readoptedEvents(database)).toEqual([
      expect.objectContaining({ subject: "repository" }),
    ]);
    expect(repositoryDevices(database).slice(1)).toEqual([
      { device, id: "repository_one" },
      { device, id: "repository_two" },
    ]);
  });

  it("re-adopts a repository and keeps as it was the worktree whose new identity another live worktree holds", async () => {
    const fixture = await fixtureWith();
    await createdSession(fixture, "command_held");
    using database = new DatabaseSync(join(fixture.root, "maia.sqlite"));
    recordBeforeReboot(database);
    const before = worktreeRow(database);
    const { device } = await identityOf(fixture.repository);
    // A live worktree recorded on the volume's new number, with the Session worktree's inodes.
    database.exec("PRAGMA foreign_keys = OFF");
    database
      .prepare(
        `INSERT INTO execution_worktree_identities (checkout_id, workspace_id,
          repository_id, instance_id, root_path, root_path_key, root_device,
          root_inode, git_directory, git_directory_key, git_directory_device,
          git_directory_inode, git_common_directory, git_common_device,
          git_common_inode, branch, base_revision, head_revision, dirty,
          ownership_kind, lifecycle_state, revision, observed_at, created_at,
          updated_at)
         SELECT 'checkout_held', 'workspace_held', repository_id,
          'instance_held', root_path || '-held', root_path_key || '-held',
          :device, root_inode, git_directory || '-held',
          git_directory_key || '-held', :device, git_directory_inode,
          git_common_directory, :device, git_common_inode, branch,
          base_revision, head_revision, dirty, ownership_kind,
          lifecycle_state, revision, observed_at, created_at, updated_at
         FROM execution_worktree_identities`,
      )
      .run({ device });

    await start(fixture);
    expect(readoptedEvents(database)).toEqual([
      expect.objectContaining({ subject: "repository" }),
    ]);
    expect(worktreeRow(database)).toEqual(before);
  });

  type Renumbering = {
    /** Each repository's device after the write. */
    readonly after: readonly (readonly [string, number])[];
    /** A recorded repository that does not move. */
    readonly held: readonly (readonly [string, number])[];
    readonly moves: readonly (readonly [string, number, number])[];
    readonly name: string;
    readonly refused: readonly string[];
  };
  it.each<Renumbering>([
    {
      after: [
        ["a", 102],
        ["b", 101],
      ],
      held: [],
      moves: [
        ["a", 101, 102],
        ["b", 102, 101],
      ],
      name: "two volumes that swapped numbers",
      refused: [],
    },
    {
      after: [
        ["a", 102],
        ["b", 103],
        ["c", 101],
      ],
      held: [],
      moves: [
        ["a", 101, 102],
        ["b", 102, 103],
        ["c", 103, 101],
      ],
      name: "three volumes whose numbers went round",
      refused: [],
    },
    {
      after: [
        ["a", 102],
        ["b", 103],
      ],
      held: [],
      moves: [
        ["a", 101, 102],
        ["b", 102, 103],
      ],
      name: "a chain of renumbered volumes",
      refused: [],
    },
    {
      after: [
        ["a", 101],
        ["b", 102],
      ],
      held: [["b", 102]],
      moves: [["a", 101, 102]],
      name: "nothing onto the number an unrelated record holds",
      refused: ["a"],
    },
  ])(
    "re-adopts $name, for repositories that share inodes, in one write",
    async ({ after, held, moves, refused }) => {
      const fixture = await fixtureWith();
      using database = new DatabaseSync(join(fixture.root, "maia.sqlite"));
      [...moves, ...held].forEach(([name, device]) => {
        insertRepository(database, {
          common: { device: String(device), inode: "901" },
          id: `repository_${name}`,
          path: join(fixture.root, name),
          root: { device: String(device), inode: "900" },
        });
      });
      const store = storeConnection(database);
      const { recorded } = listRecordedRepositories(store);
      const readoptions = moves.map(([name, from, to]): Readoption => {
        const repository = recorded.find(
          ({ repositoryId }) => repositoryId === `repository_${name}`,
        );
        if (repository === undefined) throw new Error(`No ${name}.`);
        return {
          from: BigInt(from),
          repository,
          to: BigInt(to),
          worktrees: [],
        };
      });
      const events: unknown[] = [];

      expect(
        readoptRenumberedVolumes({
          append: (event) => events.push(event),
          readoptions,
          recordedAt: "2026-12-16T00:00:00.000Z",
          store,
        }),
      ).toEqual({
        moved: moves.length - refused.length,
        refused: refused.map((name) => ({
          reason: "identity_conflict",
          subject: "repository",
          subjectId: `repository_${name}`,
        })),
      });
      expect(events).toHaveLength(moves.length - refused.length);
      expect(repositoryDevices(database)).toEqual(
        expect.arrayContaining(
          after.map(([name, device]) => ({
            device: String(device),
            id: `repository_${name}`,
          })),
        ),
      );
    },
  );

  it("fails the whole write, and moves nothing, on a store failure that is not another recorded identity", async () => {
    const fixture = await fixtureWith();
    using database = new DatabaseSync(join(fixture.root, "maia.sqlite"));
    recordBeforeReboot(database);
    const before = repositoryDevices(database);
    // A constraint other than UNIQUE, on this connection alone.
    const store = storeConnection(database);
    const [repository] = listRecordedRepositories(store).recorded;
    if (repository === undefined) throw new Error("No repository.");
    const from = repository.rootIdentity.device;
    // It refuses the move to the new device alone, after the row staged.
    database.exec(`CREATE TEMP TRIGGER refuse_update
      BEFORE UPDATE ON main.repositories
      WHEN NEW.root_device = '${String(from - 2n)}'
      BEGIN SELECT RAISE(ABORT, 'refused'); END`);

    const events: unknown[] = [];
    expect(() =>
      readoptRenumberedVolumes({
        append: (event) => events.push(event),
        readoptions: [{ from, repository, to: from - 2n, worktrees: [] }],
        recordedAt: "2026-12-16T00:00:00.000Z",
        store,
      }),
    ).toThrow("refused");
    expect(events).toEqual([]);
    expect(repositoryDevices(database)).toEqual(before);
  });
});
