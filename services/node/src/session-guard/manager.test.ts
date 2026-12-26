import type { DatabaseSync } from "node:sqlite";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  createSession,
  sessionCreateRequestDigest,
} from "../session/storage/index.js";
import {
  sessionLifecycleRequestDigest,
  sessionUnarchiveRequestDigest,
} from "../session/storage/record/index.js";
import {
  archiveSession,
  requireNotArchived,
  unarchiveSession,
} from "../session/storage/worktree/index.js";
import {
  makeSessionTestDatabase,
  seedSessionTestWorkspace,
  sessionTestRecordedAt,
} from "../testing/database/index.js";

const operator = "actor_local_user";
const at = sessionTestRecordedAt;

type Creator = {
  readonly labels?: Record<string, string>;
  readonly parentSessionId?: string;
  readonly role?: "orchestrator" | "worker";
  readonly title?: string;
  readonly workspaceId?: string;
};

const create = (
  database: DatabaseSync,
  commandId: string,
  creator: Creator = {},
) => {
  const parameters = {
    commandId,
    expectedRevision: "0" as const,
    ...(creator.labels === undefined ? {} : { labels: creator.labels }),
    ...(creator.role === undefined ? {} : { role: creator.role }),
    ...(creator.title === undefined ? {} : { title: creator.title }),
    workspaceId: creator.workspaceId ?? "workspace_01",
  };
  return createSession(
    database,
    {
      actorId: operator,
      parameters,
      ...(creator.parentSessionId === undefined
        ? {}
        : { parentSessionId: creator.parentSessionId }),
      requestDigest: sessionCreateRequestDigest(
        parameters,
        creator.parentSessionId,
      ),
    },
    at,
  );
};

const manager = (database: DatabaseSync, commandId: string, owner = "ana") =>
  create(database, commandId, {
    labels: { owner },
    role: "orchestrator",
  });

const archive = (
  database: DatabaseSync,
  sessionId: string,
  currentRevision = "1",
) => {
  const parameters = {
    commandId: `command_archive_${sessionId}_${currentRevision}`,
    expectedRevision: currentRevision,
    sessionId,
  };
  return archiveSession(
    database,
    {
      actorId: operator,
      currentRevision,
      parameters,
      requestDigest: sessionLifecycleRequestDigest(
        "session.archive",
        parameters,
      ),
    },
    at,
  );
};

const unarchive = (
  database: DatabaseSync,
  sessionId: string,
  expectedRevision: string,
) => {
  const parameters = {
    commandId: `command_unarchive_${sessionId}_${expectedRevision}`,
    expectedRevision,
    sessionId,
  };
  return unarchiveSession(
    database,
    {
      actorId: operator,
      parameters,
      requestDigest: sessionUnarchiveRequestDigest(parameters),
    },
    at,
  );
};

describe("one manager per Project and owner", () => {
  let database: DatabaseSync;
  beforeEach(() => {
    database = makeSessionTestDatabase();
    seedSessionTestWorkspace(database, {
      projectId: "project_02",
      revision: 2n,
      workspaceId: "workspace_02",
    });
  });
  afterEach(() => {
    database.close();
  });

  it("refuses a second manager of the same owner and names the first", () => {
    const first = manager(database, "command_manager_1");
    expect(() => manager(database, "command_manager_2")).toThrow(
      expect.objectContaining({
        code: "manager_exists",
        message: expect.stringContaining(first.session.id),
        retryable: false,
      }),
    );
    expect(
      database.prepare("SELECT COUNT(*) AS count FROM sessions").get(),
    ).toMatchObject({ count: 1 });
  });

  it("lets another owner and another Project each have a manager", () => {
    manager(database, "command_manager_1");
    expect(manager(database, "command_manager_2", "bo").delivery).toBe("new");
    expect(
      create(database, "command_manager_3", {
        labels: { owner: "ana" },
        role: "orchestrator",
        workspaceId: "workspace_02",
      }).delivery,
    ).toBe("new");
  });

  it("replays a manager create after the slot is taken", () => {
    const first = manager(database, "command_manager_1");
    const replay = manager(database, "command_manager_1");
    expect(replay.delivery).toBe("duplicate");
    expect(replay.session.id).toBe(first.session.id);
  });

  it("keeps the slot while the manager is stopped", () => {
    const first = manager(database, "command_manager_1");
    database
      .prepare("UPDATE sessions SET state = 'stopped' WHERE session_id = ?")
      .run(first.session.id);
    expect(() => manager(database, "command_manager_2")).toThrow(
      expect.objectContaining({ code: "manager_exists" }),
    );
  });

  it("does not count an orchestrator child as a manager", () => {
    database
      .prepare(
        `INSERT INTO project_session_guards(
          project_id, max_depth, max_live_children, max_messages_per_minute,
          max_leases_per_session, updated_at
        ) VALUES ('project_01', 2, 4, 60, 4, ?)`,
      )
      .run(at);
    database
      .prepare(
        `INSERT INTO aggregate_revisions(aggregate_type, aggregate_id, revision)
         VALUES ('project_guard', 'project_01', 1)`,
      )
      .run();
    const first = manager(database, "command_manager_1");
    const child = create(database, "command_child_1", {
      labels: { owner: "bo" },
      parentSessionId: first.session.id,
      role: "orchestrator",
    });
    expect(child.delivery).toBe("new");
    expect(manager(database, "command_manager_2", "bo").delivery).toBe("new");
  });

  it("needs an owner label on a top-level orchestrator, not on a worker", () => {
    expect(() =>
      create(database, "command_manager_1", { role: "orchestrator" }),
    ).toThrow(expect.objectContaining({ code: "configuration_invalid" }));
    expect(create(database, "command_worker_1").delivery).toBe("new");
    expect(
      create(database, "command_worker_2", { labels: { owner: "ana" } })
        .delivery,
    ).toBe("new");
  });

  it("ignores an orchestrator that never had an owner label", () => {
    const legacy = create(database, "command_worker_1");
    database.exec("DROP TRIGGER session_lineage_immutable");
    database
      .prepare(
        "UPDATE session_lineage SET role = 'orchestrator' WHERE session_id = ?",
      )
      .run(legacy.session.id);
    expect(manager(database, "command_manager_1").delivery).toBe("new");
  });

  it("frees the slot when the archive finishes, and refuses to restart the old manager", () => {
    const first = manager(database, "command_manager_1");
    expect(() => archive(database, first.session.id, "9")).toThrow(
      expect.objectContaining({ code: "storage_conflict" }),
    );
    expect(() => manager(database, "command_manager_2")).toThrow(
      expect.objectContaining({ code: "manager_exists" }),
    );
    archive(database, first.session.id);
    const second = manager(database, "command_manager_2");
    expect(second.session.id).not.toBe(first.session.id);
    expect(() => {
      requireNotArchived(database, first.session.id);
    }).toThrow(expect.objectContaining({ code: "storage_conflict" }));
    expect(() => {
      requireNotArchived(database, second.session.id);
    }).not.toThrow();
  });

  it("restores an archived manager while its slot is free, never beside a second one", () => {
    const first = manager(database, "command_manager_1");
    const archived = archive(database, first.session.id);
    const second = manager(database, "command_manager_2");
    expect(() =>
      unarchive(database, first.session.id, archived.session.revision),
    ).toThrow(expect.objectContaining({ code: "manager_exists" }));
    const retired = archive(
      database,
      second.session.id,
      second.session.revision,
    );
    expect(retired.session.state).toBe("stopped");
    const restored = unarchive(
      database,
      first.session.id,
      archived.session.revision,
    );
    expect(restored.session.archivedAt).toBeUndefined();
    expect(() => {
      requireNotArchived(database, first.session.id);
    }).not.toThrow();
    expect(() => manager(database, "command_manager_3")).toThrow(
      expect.objectContaining({ code: "manager_exists" }),
    );
  });
});

describe("a manager's default title", () => {
  let database: DatabaseSync;
  beforeEach(() => {
    database = makeSessionTestDatabase();
  });
  afterEach(() => {
    database.close();
  });

  it("is the Project name and the owner, unless the caller names the Session", () => {
    expect(manager(database, "command_manager_1").session.title).toBe(
      "Project · ana",
    );
    expect(
      create(database, "command_manager_2", {
        labels: { owner: "bo" },
        role: "orchestrator",
        title: "Bo's lane",
      }).session.title,
    ).toBe("Bo's lane");
    expect(
      create(database, "command_worker_1", {
        labels: { owner: "ana" },
        role: "worker",
      }).session.title,
    ).toBeUndefined();
  });
});
