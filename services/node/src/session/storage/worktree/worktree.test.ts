import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { Effect } from "effect";
import { afterEach, describe, expect, it } from "vitest";

import { projectWorkspaceRequestDigest } from "../../../project-workspace/storage/index.js";
import type { ResolvedProfilePaths } from "../../../runtime/index.js";
import {
  nodeDatabaseInternals,
  type NodeDatabaseResource,
} from "../../../storage/database/index.js";
import { grantConnectionToProject } from "../../../testing/connection-access.js";
import {
  sessionArchiveRequestDigest,
  sessionCreateRequestDigest,
  sessionLifecycleRequestDigest,
  sessionStartRequestDigest,
  sessionUnarchiveRequestDigest,
} from "../record/index.js";

const actorId = "actor_local_user";
const baseRevision = "a".repeat(40);
const branchRevision = "b".repeat(40);
const roots: string[] = [];
const releases: NodeDatabaseResource[] = [];

afterEach(async () => {
  await Promise.all(
    releases
      .splice(0)
      .map((database) =>
        Effect.runPromise(database.release.pipe(Effect.ignore)),
      ),
  );
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { force: true, recursive: true })),
  );
});

const run = <TValue, TError>(effect: Effect.Effect<TValue, TError>) =>
  Effect.runPromise(effect);

const makePaths = async (): Promise<ResolvedProfilePaths> => {
  const root = await mkdtemp(join(tmpdir(), "maia-s5-storage-"));
  roots.push(root);
  return {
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
  };
};

const registerWorkspace = async (database: NodeDatabaseResource) => {
  const parameters = {
    commandId: "command_s5_project",
    expectedRevision: "0" as const,
    name: "Coder",
    rootPath: "/repositories/coder",
  };
  const registered = await run(
    database.registerProject({
      actorId,
      inspected: {
        branch: "main",
        dirty: false,
        gitCommonDirectory: "/repositories/coder/.git",
        gitCommonDirectoryIdentity: { device: 1n, inode: 2n },
        headRevision: baseRevision,
        rootIdentity: { device: 1n, inode: 1n },
        rootPath: parameters.rootPath,
      },
      parameters,
      requestDigest: projectWorkspaceRequestDigest({
        method: "project.register",
        parameters,
      }),
      verifyRepositoryIdentity: Effect.void,
    }),
  );
  return {
    projectId: registered.project.id,
    workspaceId: registered.workspace.id,
  };
};

const createConnection = async (
  database: NodeDatabaseResource,
  projectId: string,
) => {
  const result = await run(
    database.executeConnectionRequest(actorId, {
      method: "connection.create",
      parameters: {
        commandId: "command_s5_connection",
        configRootKind: "maia-managed",
        executor: "codex-cli",
        maxConcurrentSessions: 16,
        name: "coder",
      },
    }),
  );
  if (!("connection" in result)) throw new Error("Connection missing.");
  const { connectionId } = result.connection;
  await run(
    grantConnectionToProject(database, { actorId, connectionId, projectId }),
  );
  return connectionId;
};

const fixture = async () => {
  const paths = await makePaths();
  const database = await run(
    nodeDatabaseInternals.acquireAtVersion(
      paths,
      nodeDatabaseInternals.latestSchemaVersion,
    ),
  );
  releases.push(database);
  const { projectId, workspaceId } = await registerWorkspace(database);
  const connectionId = await createConnection(database, projectId);
  return { connectionId, database, paths, workspaceId };
};

type Fixture = Awaited<ReturnType<typeof fixture>>;

const createCoding = (
  current: Fixture,
  options: {
    readonly commandId?: string;
    readonly prepared?: boolean;
    readonly setupCommand?: readonly string[];
    readonly workerSkills?: boolean;
  } = {},
) => {
  const parameters = {
    commandId: options.commandId ?? "command_s5_create",
    connectionId: current.connectionId,
    expectedRevision: "0" as const,
    workspaceId: current.workspaceId,
    worktree: { baseRef: "main" },
  };
  return current.database.createSession({
    actorId,
    parameters,
    requestDigest: sessionCreateRequestDigest(parameters),
    ...(options.prepared === false
      ? {}
      : {
          worktree: {
            baseRef: "main",
            baseRevision,
            branch: `maia/${current.workspaceId}`,
            copiedPaths: [".env"],
            ...(options.setupCommand === undefined
              ? {}
              : { setupCommand: options.setupCommand }),
            sourceWorkspaceId: current.workspaceId,
            workerSkills: options.workerSkills ?? true,
            workspaceId: current.workspaceId,
          },
        }),
  });
};

const createReadOnly = (current: Fixture) => {
  const parameters = {
    commandId: "command_s5_read_only",
    connectionId: current.connectionId,
    expectedRevision: "0" as const,
    workspaceId: current.workspaceId,
  };
  return current.database.createSession({
    actorId,
    parameters,
    requestDigest: sessionCreateRequestDigest(parameters),
  });
};

const archive = (
  current: Fixture,
  input: {
    readonly commandId?: string;
    readonly currentRevision: string;
    /** A Session without a worktree has none to keep. */
    readonly kept?: false;
    /** When the Node may prune the worktree; past by default. */
    readonly pruneAfter?: string;
    readonly sessionId: string;
    readonly summary?: string;
    readonly transcriptPath?: string;
  },
) => {
  const parameters = {
    commandId: input.commandId ?? "command_s5_archive",
    expectedRevision: input.currentRevision,
    sessionId: input.sessionId,
    ...(input.summary === undefined ? {} : { summary: input.summary }),
    ...(input.transcriptPath === undefined
      ? {}
      : { transcriptPath: input.transcriptPath }),
  };
  return current.database.sessionWorktrees.archive({
    actorId,
    currentRevision: input.currentRevision,
    parameters,
    requestDigest: sessionArchiveRequestDigest(parameters),
    ...(input.kept === false
      ? {}
      : {
          worktree: {
            pruneAfter: input.pruneAfter ?? "2026-10-02T13:00:00.000Z",
            snapshot: { branchRevision, snapshot: "committed" as const },
          },
        }),
  });
};

/** A prune time no test run reaches. */
const LATER = "2999-01-01T00:00:00.000Z";

const unarchive = (
  current: Fixture,
  input: {
    readonly commandId?: string;
    readonly expectedRevision: string;
    readonly sessionId: string;
  },
) => {
  const parameters = {
    commandId: input.commandId ?? "command_s5_unarchive",
    expectedRevision: input.expectedRevision,
    sessionId: input.sessionId,
  };
  return current.database.sessionWorktrees.unarchive({
    actorId,
    parameters,
    requestDigest: sessionUnarchiveRequestDigest(parameters),
  });
};

/** A person's confirmation of the Project's setup script for the Session. */
const approval = (
  current: Fixture,
  sessionId: string,
  input: {
    readonly commandId: string;
    readonly previousDigest?: string;
    readonly setupDigest: string;
  },
) =>
  current.database.sessionWorktrees.approveSetup({
    actorId,
    commandId: input.commandId,
    ...(input.previousDigest === undefined
      ? {}
      : { previousDigest: input.previousDigest }),
    requestDigest: input.setupDigest,
    sessionId,
    setupDigest: input.setupDigest,
    sourceWorkspaceId: current.workspaceId,
  });

/** The setup result and events of the Session, read apart from the Node's own queries. */
const readSetupRecord = (current: Fixture, sessionId: string) => {
  const raw = new DatabaseSync(current.paths.databasePath);
  try {
    const row = raw
      .prepare(
        "SELECT setup_digest AS digest, setup_state AS state FROM session_worktrees WHERE session_id = ?",
      )
      .get(sessionId);
    return {
      digest: { digest: row?.digest ?? undefined, state: row?.state },
      events: raw
        .prepare(
          `SELECT event_type AS kind, payload_json AS payload
           FROM domain_events
           WHERE aggregate_type = 'session-worktree-setup' AND aggregate_id = ?
             AND event_type = 'session.setup.completed'
           ORDER BY global_sequence`,
        )
        .all(sessionId)
        .map((event) => ({
          kind: event.kind,
          payload: JSON.parse(String(event.payload)) as unknown,
        })),
    };
  } finally {
    raw.close();
  }
};

describe("coding Session worktree storage", () => {
  it("records the worktree with the Session and journals what Maia made", async () => {
    const current = await fixture();
    const created = await run(createCoding(current));
    expect(created.session.worktree).toEqual({
      baseRef: "main",
      baseRevision,
      branch: `maia/${current.workspaceId}`,
      setup: "none",
      skills: [],
      state: "active",
    });
    const events = await run(
      current.database.listSessionEvents({
        afterSessionCursor: "0",
        limit: 8,
        sessionId: created.session.id,
      }),
    );
    expect(events.items[0]?.payload).toMatchObject({
      worktree: { baseRef: "main", baseRevision },
    });
  });

  it("records the worker Skills of each launch unless the Project turned them off", async () => {
    const current = await fixture();
    const created = await run(createCoding(current));
    const skills = [{ digest: "c".repeat(64), name: "maia-worker" }];
    await run(
      current.database.sessionWorktrees.recordSkills({
        sessionId: created.session.id,
        skills,
      }),
    );
    const shown = await run(current.database.showSession(created.session.id));
    expect(shown.session.worktree?.skills).toEqual(skills);
    const record = await run(
      current.database.sessionWorktrees.read(created.session.id),
    );
    expect(record?.skills).toEqual(skills);

    const off = await run(
      createCoding(current, {
        commandId: "command_s5_off",
        workerSkills: false,
      }),
    );
    await run(
      current.database.sessionWorktrees.recordSkills({
        sessionId: off.session.id,
        skills,
      }),
    );
    const offShown = await run(current.database.showSession(off.session.id));
    expect(offShown.session.worktree).not.toHaveProperty("skills");
  });

  it("refuses a coding Session without a worktree the Node prepared", async () => {
    const current = await fixture();
    await expect(
      run(createCoding(current, { prepared: false })),
    ).rejects.toMatchObject({ code: "configuration_invalid" });
  });

  it("archives at the exact revision, once, and replays the same receipt", async () => {
    const current = await fixture();
    const { session } = await run(createCoding(current));
    await expect(
      run(archive(current, { currentRevision: "9", sessionId: session.id })),
    ).rejects.toMatchObject({ code: "storage_conflict" });
    const archived = await run(
      archive(current, {
        currentRevision: session.revision,
        sessionId: session.id,
      }),
    );
    expect(archived).toMatchObject({
      archive: { branchRevision, snapshot: "committed" },
      delivery: "new",
      session: { state: "stopped", worktree: { state: "archived" } },
    });
    const replay = await run(
      archive(current, {
        currentRevision: session.revision,
        sessionId: session.id,
      }),
    );
    expect(replay.delivery).toBe("duplicate");
    expect(replay.receipt.receiptId).toBe(archived.receipt.receiptId);
    await expect(
      run(
        archive(current, {
          commandId: "command_s5_archive_again",
          currentRevision: archived.session.revision,
          sessionId: session.id,
        }),
      ),
    ).rejects.toMatchObject({ code: "storage_conflict" });
  });

  it("clears a switch's fence and moves the stop epoch when it archives a coding Session", async () => {
    const current = await fixture();
    const { session } = await run(createCoding(current));
    const raw = new DatabaseSync(current.paths.databasePath);
    try {
      raw
        .prepare(
          "UPDATE sessions SET switch_fence = 'command_switch', stop_revision = 7 WHERE session_id = ?",
        )
        .run(session.id);
      await run(
        archive(current, {
          currentRevision: session.revision,
          sessionId: session.id,
        }),
      );
      const row = raw
        .prepare(
          "SELECT switch_fence AS fence, stop_revision AS epoch FROM sessions WHERE session_id = ?",
        )
        .get(session.id);
      expect(row?.fence).toBeNull();
      expect(Number(row?.epoch)).toBeGreaterThan(7);
    } finally {
      raw.close();
    }
  });

  it("keeps the caller's summary and transcript path with the archive receipt and replays them", async () => {
    const current = await fixture();
    const { session } = await run(createReadOnly(current));
    const note = {
      currentRevision: session.revision,
      kept: false as const,
      sessionId: session.id,
      summary: "Shipped the fix; two follow-ups filed.",
      transcriptPath: "/home/ana/.claude/projects/app/abc.jsonl",
    };
    const retired = await run(archive(current, note));
    expect(retired).toMatchObject({
      delivery: "new",
      summary: note.summary,
      transcriptPath: note.transcriptPath,
    });
    const replay = await run(archive(current, note));
    expect(replay).toMatchObject({
      delivery: "duplicate",
      summary: note.summary,
      transcriptPath: note.transcriptPath,
    });
    await expect(
      run(archive(current, { ...note, summary: "Another note." })),
    ).rejects.toMatchObject({ code: "storage_conflict" });
    expect(
      sessionArchiveRequestDigest({
        commandId: "c",
        expectedRevision: "1",
        sessionId: "s",
      }),
    ).toBe(
      sessionLifecycleRequestDigest("session.archive", {
        commandId: "c",
        expectedRevision: "1",
        sessionId: "s",
      }),
    );
  });

  it("retires a Session without a worktree: it stops, with no archive, once", async () => {
    const current = await fixture();
    const { session } = await run(createReadOnly(current));
    const retired = await run(
      archive(current, {
        currentRevision: session.revision,
        kept: false,
        sessionId: session.id,
      }),
    );
    expect(retired.archive).toBeUndefined();
    expect(retired).toMatchObject({
      delivery: "new",
      receipt: { method: "session.archive", state: "succeeded" },
      session: { state: "stopped" },
    });
    expect(retired.session.worktree).toBeUndefined();
    const replay = await run(
      archive(current, {
        currentRevision: session.revision,
        kept: false,
        sessionId: session.id,
      }),
    );
    expect(replay.delivery).toBe("duplicate");
    expect(replay.receipt.receiptId).toBe(retired.receipt.receiptId);
    await expect(
      run(
        archive(current, {
          commandId: "command_s5_stale",
          currentRevision: session.revision,
          kept: false,
          sessionId: session.id,
        }),
      ),
    ).rejects.toMatchObject({ code: "storage_conflict" });
    const coding = await run(createCoding(current));
    await expect(
      run(
        archive(current, {
          currentRevision: coding.session.revision,
          kept: false,
          sessionId: coding.session.id,
        }),
      ),
    ).rejects.toMatchObject({ code: "storage_conflict" });
  });

  it("refuses to archive a running Session and to restart an archived one", async () => {
    const current = await fixture();
    const { session } = await run(createCoding(current));
    const start = {
      commandId: "command_s5_start",
      expectedRevision: session.revision,
      sessionId: session.id,
    };
    const started = await run(
      current.database.startSession({
        actorId,
        parameters: start,
        requestDigest: sessionStartRequestDigest(start),
      }),
    );
    await expect(
      run(
        archive(current, {
          currentRevision: started.session.revision,
          sessionId: session.id,
        }),
      ),
    ).rejects.toMatchObject({ code: "storage_conflict" });
    const stop = {
      commandId: "command_s5_stop",
      expectedRevision: started.session.revision,
      sessionId: session.id,
    };
    const stopped = await run(
      current.database.stopSession({
        actorId,
        parameters: stop,
        requestDigest: sessionLifecycleRequestDigest("session.stop", stop),
      }),
    );
    const archived = await run(
      archive(current, {
        currentRevision: stopped.session.revision,
        sessionId: session.id,
      }),
    );
    const resume = {
      commandId: "command_s5_resume",
      expectedRevision: archived.session.revision,
      sessionId: session.id,
    };
    await expect(
      run(
        current.database.resumeSession({
          actorId,
          parameters: resume,
          requestDigest: sessionLifecycleRequestDigest(
            "session.resume",
            resume,
          ),
        }),
      ),
    ).rejects.toMatchObject({ code: "storage_conflict" });
  });

  it("records a removal once, with a proof that cites a real receipt, only after the archive", async () => {
    const current = await fixture();
    const { session } = await run(createCoding(current));
    const removal = {
      cleanupCommandId: "command_s5_archive",
      cleanupOperationId: "operation_s5_remove",
      sessionId: session.id,
    };
    await expect(
      run(current.database.sessionWorktrees.recordRemoved(removal)),
    ).rejects.toMatchObject({ code: "storage_conflict" });
    await run(
      archive(current, {
        currentRevision: session.revision,
        sessionId: session.id,
      }),
    );
    await expect(
      run(
        current.database.sessionWorktrees.recordRemoved({
          ...removal,
          cleanupCommandId: "command_without_receipt",
        }),
      ),
    ).rejects.toMatchObject({ code: "storage_failed" });
    await run(current.database.sessionWorktrees.recordRemoved(removal));
    const removed = await run(current.database.showSession(session.id));
    await run(current.database.sessionWorktrees.recordRemoved(removal));
    const replayed = await run(current.database.showSession(session.id));
    expect(replayed.session).toEqual(removed.session);
    expect(removed.session.worktree?.state).toBe("removed");
    const record = await run(
      current.database.sessionWorktrees.read(session.id),
    );
    expect(record).toMatchObject({
      cleanupOperationId: "operation_s5_remove",
      state: "removed",
    });
    await expect(
      run(
        current.database.sessionWorktrees.recordRemoved({
          ...removal,
          cleanupOperationId: "operation_other",
        }),
      ),
    ).rejects.toMatchObject({ code: "storage_conflict" });
  });

  it("lists only archived worktrees whose delay has passed", async () => {
    const current = await fixture();
    const { session } = await run(createCoding(current));
    await run(
      archive(current, {
        currentRevision: session.revision,
        sessionId: session.id,
      }),
    );
    const early = await run(
      current.database.sessionWorktrees.listDue("2026-10-02T12:59:59.000Z", 8),
    );
    const due = await run(
      current.database.sessionWorktrees.listDue("2026-10-02T13:00:00.000Z", 8),
    );
    expect([early.length, due.map((record) => record.sessionId)]).toEqual([
      0,
      [session.id],
    ]);
  });

  it("restores an archived coding Session and its worktree at the exact revision, once, so it resumes", async () => {
    const current = await fixture();
    const { session } = await run(createCoding(current));
    const start = {
      commandId: "command_s5_start_restored",
      expectedRevision: session.revision,
      sessionId: session.id,
    };
    const started = await run(
      current.database.startSession({
        actorId,
        parameters: start,
        requestDigest: sessionStartRequestDigest(start),
      }),
    );
    const stop = {
      commandId: "command_s5_stop_restored",
      expectedRevision: started.session.revision,
      sessionId: session.id,
    };
    const stopped = await run(
      current.database.stopSession({
        actorId,
        parameters: stop,
        requestDigest: sessionLifecycleRequestDigest("session.stop", stop),
      }),
    );
    const archived = await run(
      archive(current, {
        currentRevision: stopped.session.revision,
        pruneAfter: LATER,
        sessionId: session.id,
      }),
    );
    await expect(
      run(
        unarchive(current, {
          expectedRevision: stopped.session.revision,
          sessionId: session.id,
        }),
      ),
    ).rejects.toMatchObject({ code: "storage_conflict" });
    const restored = await run(
      unarchive(current, {
        expectedRevision: archived.session.revision,
        sessionId: session.id,
      }),
    );
    expect(restored).toMatchObject({
      delivery: "new",
      receipt: { method: "session.unarchive", state: "succeeded" },
      session: { state: "stopped", worktree: { state: "active" } },
    });
    expect(restored.session.archivedAt).toBeUndefined();
    const record = await run(
      current.database.sessionWorktrees.read(session.id),
    );
    expect([
      record?.state,
      record?.pruneAfter ?? "none",
      record?.snapshot ?? "none",
    ]).toEqual(["active", "none", "none"]);
    const replay = await run(
      unarchive(current, {
        expectedRevision: archived.session.revision,
        sessionId: session.id,
      }),
    );
    expect(replay.delivery).toBe("duplicate");
    expect(replay.receipt.receiptId).toBe(restored.receipt.receiptId);
    await expect(
      run(
        unarchive(current, {
          commandId: "command_s5_unarchive_again",
          expectedRevision: restored.session.revision,
          sessionId: session.id,
        }),
      ),
    ).rejects.toMatchObject({ code: "storage_conflict" });
    const resume = {
      commandId: "command_s5_resume_restored",
      expectedRevision: restored.session.revision,
      sessionId: session.id,
    };
    const resumed = await run(
      current.database.resumeSession({
        actorId,
        parameters: resume,
        requestDigest: sessionLifecycleRequestDigest("session.resume", resume),
      }),
    );
    expect(resumed.session.state).not.toBe("stopped");
    expect(
      await run(current.database.sessionWorktrees.listDue(LATER, 8)),
    ).toEqual([]);
  });

  it("restores a Session without a worktree, and refuses one past its prune time or pruned", async () => {
    const current = await fixture();
    const readOnly = await run(createReadOnly(current));
    const retired = await run(
      archive(current, {
        currentRevision: readOnly.session.revision,
        kept: false,
        sessionId: readOnly.session.id,
      }),
    );
    const back = await run(
      unarchive(current, {
        expectedRevision: retired.session.revision,
        sessionId: readOnly.session.id,
      }),
    );
    expect(back.session.archivedAt).toBeUndefined();
    expect(back.session.worktree).toBeUndefined();
    const { session } = await run(
      createCoding(current, { commandId: "command_s5_due" }),
    );
    const due = await run(
      archive(current, {
        commandId: "command_s5_archive_due",
        currentRevision: session.revision,
        sessionId: session.id,
      }),
    );
    const late = {
      commandId: "command_s5_unarchive_due",
      expectedRevision: due.session.revision,
      sessionId: session.id,
    };
    await expect(run(unarchive(current, late))).rejects.toMatchObject({
      code: "storage_conflict",
      message: expect.stringMatching(/create a new Session from its branch/u),
    });
    await run(
      current.database.sessionWorktrees.recordRemoved({
        cleanupCommandId: "command_s5_archive_due",
        cleanupOperationId: "operation_s5_due",
        sessionId: session.id,
      }),
    );
    const removed = await run(current.database.showSession(session.id));
    await expect(
      run(
        unarchive(current, {
          ...late,
          commandId: "command_s5_unarchive_removed",
          expectedRevision: removed.session.revision,
        }),
      ),
    ).rejects.toMatchObject({ code: "storage_conflict" });
    await expect(
      run(
        unarchive(current, {
          commandId: "command_s5_not_archived",
          expectedRevision: back.session.revision,
          sessionId: readOnly.session.id,
        }),
      ),
    ).rejects.toMatchObject({
      code: "storage_conflict",
      message: "The Session is not archived.",
      retryable: false,
    });
  });

  it("refuses to restore a coding Session whose checkout the Node records as gone", async () => {
    const current = await fixture();
    const { session } = await run(
      createCoding(current, { commandId: "command_s5_gone" }),
    );
    const archived = await run(
      archive(current, {
        commandId: "command_s5_archive_gone",
        currentRevision: session.revision,
        pruneAfter: LATER,
        sessionId: session.id,
      }),
    );
    const raw = new DatabaseSync(current.paths.databasePath);
    try {
      // The restore reads the identity's state; its references play no part.
      raw.exec("PRAGMA foreign_keys = OFF");
      const hex = "a".repeat(40);
      raw
        .prepare(
          `INSERT INTO execution_worktree_identities(checkout_id, workspace_id,
           repository_id, instance_id, root_path, root_path_key, root_device,
           root_inode, git_directory, git_directory_key, git_directory_device,
           git_directory_inode, git_common_directory, git_common_device,
           git_common_inode, branch, base_revision, head_revision, dirty,
           ownership_kind, lifecycle_state, revision, observed_at, created_at,
           updated_at)
           VALUES ('checkout_gone', ?, 'repository_gone', 'instance_gone',
           '/w/gone', '/w/gone', '1', '2', '/w/gone/.git', '/w/gone/.git',
           '3', '4', '/r/.git', '5', '6', 'maia/gone', ?, ?, 0,
           'maia-created', 'removed', 2, ?, ?, ?)`,
        )
        .run(
          session.workspaceId,
          hex,
          hex,
          session.createdAt,
          session.createdAt,
          session.createdAt,
        );
    } finally {
      raw.close();
    }
    await expect(
      run(
        unarchive(current, {
          commandId: "command_s5_unarchive_gone",
          expectedRevision: archived.session.revision,
          sessionId: session.id,
        }),
      ),
    ).rejects.toMatchObject({
      code: "storage_conflict",
      message: expect.stringMatching(/checkout is gone/u),
    });
  });

  it("keeps the record: identity fixed, state forward, rows never deleted", async () => {
    const current = await fixture();
    const { session } = await run(createCoding(current));
    await run(
      archive(current, {
        currentRevision: session.revision,
        sessionId: session.id,
      }),
    );
    const raw = new DatabaseSync(current.paths.databasePath);
    try {
      const statements = [
        "UPDATE session_worktrees SET state = 'active' WHERE session_id = ?",
        "UPDATE session_worktrees SET branch = 'maia/other' WHERE session_id = ?",
        "DELETE FROM session_worktrees WHERE session_id = ?",
      ];
      expect(
        statements.map((sql) => {
          try {
            raw.prepare(sql).run(session.id);
            return "applied";
          } catch {
            return "refused";
          }
        }),
      ).toEqual(["refused", "refused", "refused"]);
    } finally {
      raw.close();
    }
  });

  describe("setup approval and result", () => {
    const setupCommand = ["/bin/sh", "setup.sh"];
    const digestOne = "1".repeat(64);
    const digestTwo = "2".repeat(64);

    it("replaces exactly the approval the preview saw, so another Session's confirmation is not overwritten", async () => {
      const current = await fixture();
      const { session } = await run(createCoding(current, { setupCommand }));
      const { sessionWorktrees } = current.database;
      await run(
        approval(current, session.id, {
          commandId: "command_one",
          setupDigest: digestOne,
        }),
      );

      const refused = await run(
        Effect.flip(
          approval(current, session.id, {
            commandId: "command_two",
            setupDigest: digestTwo,
          }),
        ),
      );

      expect(refused).toMatchObject({
        code: "storage_conflict",
        message:
          "The Project's setup approval changed since the preview: preview the script again.",
        retryable: true,
      });
      expect(
        await run(sessionWorktrees.readSetupApproval(current.workspaceId)),
      ).toBe(digestOne);
      expect(
        await run(
          sessionWorktrees.replaySetupApproval({
            actorId,
            commandId: "command_two",
            requestDigest: digestTwo,
          }),
        ),
      ).toBeUndefined();

      await run(
        approval(current, session.id, {
          commandId: "command_three",
          previousDigest: digestOne,
          setupDigest: digestTwo,
        }),
      );
      expect(
        await run(sessionWorktrees.readSetupApproval(current.workspaceId)),
      ).toBe(digestTwo);
    });

    it("keeps the digest of the script that ran with the setup result and journals the result once", async () => {
      const current = await fixture();
      const { session } = await run(createCoding(current, { setupCommand }));
      const { sessionWorktrees } = current.database;

      await run(
        sessionWorktrees.recordSetup({
          sessionId: session.id,
          state: "failed",
        }),
      );
      expect(readSetupRecord(current, session.id)).toMatchObject({
        digest: { digest: undefined, state: "failed" },
        events: [
          {
            kind: "session.setup.completed",
            payload: { sessionId: session.id, state: "failed" },
          },
        ],
      });

      await run(
        sessionWorktrees.recordSetup({
          sessionId: session.id,
          setupDigest: digestOne,
          state: "succeeded",
        }),
      );
      await run(
        sessionWorktrees.recordSetup({
          sessionId: session.id,
          setupDigest: digestTwo,
          state: "succeeded",
        }),
      );

      const settled = readSetupRecord(current, session.id);
      expect(settled.digest).toMatchObject({
        digest: digestOne,
        state: "succeeded",
      });
      expect(settled.events.map(({ payload }) => payload)).toEqual([
        { sessionId: session.id, state: "failed" },
        { sessionId: session.id, setupDigest: digestOne, state: "succeeded" },
      ]);
    });
  });
});
