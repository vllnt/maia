import type { DatabaseSync } from "node:sqlite";

import {
  DEFAULT_SESSION_GUARD_LIMITS,
  type SessionGuardLimits,
} from "@maiaos/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  createSession,
  sessionCreateRequestDigest,
} from "../session/storage/index.js";
import {
  makeSessionTestDatabase,
  sessionTestRecordedAt,
} from "../testing/database.js";

import { readSessionLineage } from "./admission.js";
import { readProjectGuard } from "./limits.js";
import { setProjectGuard } from "./project-guard.js";

const operator = "actor_local_user";
const at = sessionTestRecordedAt;

const limits = (change: Partial<SessionGuardLimits>): SessionGuardLimits => ({
  ...DEFAULT_SESSION_GUARD_LIMITS,
  ...change,
});

const setGuard = (
  database: DatabaseSync,
  change: Partial<SessionGuardLimits>,
  expectedRevision = "0",
) =>
  setProjectGuard(
    database,
    {
      actorId: operator,
      parameters: {
        commandId: `command_guard_${expectedRevision}`,
        expectedRevision,
        limits: limits(change),
        projectId: "project_01",
      },
    },
    at,
  );

const create = (
  database: DatabaseSync,
  commandId: string,
  creator: {
    readonly parentSessionId?: string;
    readonly role?: "orchestrator";
  } = {},
) => {
  const parameters = {
    commandId,
    expectedRevision: "0" as const,
    ...(creator.role === undefined ? {} : { role: creator.role }),
    workspaceId: "workspace_01",
  };
  return createSession(
    database,
    {
      actorId:
        creator.parentSessionId === undefined
          ? operator
          : `actor_${creator.parentSessionId}`,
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

const count = (database: DatabaseSync, sql: string): number =>
  Number(
    (database.prepare(sql).get() as { readonly count: bigint | number }).count,
  );

describe("Project guards", () => {
  let database: DatabaseSync;
  beforeEach(() => {
    database = makeSessionTestDatabase();
  });
  afterEach(() => {
    database.close();
  });

  it("reads the defaults at revision 0 until a person sets the guards", () => {
    expect(readProjectGuard(database, "project_01")).toEqual({
      limits: DEFAULT_SESSION_GUARD_LIMITS,
      projectId: "project_01",
      revision: "0",
      schemaVersion: "maia.session-guard/v1",
      source: "default",
    });
    expect(() => readProjectGuard(database, "project_missing")).toThrow(
      expect.objectContaining({ code: "resource_not_found" }),
    );
  });

  it("sets all four limits at the exact revision with a receipt, replays and refuses a stale revision", () => {
    const first = setGuard(database, { maxDepth: 2, maxLiveChildren: 3 });
    expect(first).toMatchObject({
      delivery: "new",
      guard: {
        limits: limits({ maxDepth: 2, maxLiveChildren: 3 }),
        revision: "1",
        source: "project",
        updatedAt: at,
      },
      receipt: {
        actorId: operator,
        aggregateRevision: "1",
        method: "project.guard.set",
        target: { id: "project_01", type: "project_guard" },
      },
    });
    expect(setGuard(database, { maxDepth: 2, maxLiveChildren: 3 })).toEqual({
      ...first,
      delivery: "duplicate",
    });
    expect(() =>
      setProjectGuard(
        database,
        {
          actorId: operator,
          parameters: {
            commandId: "command_guard_stale",
            expectedRevision: "0",
            limits: limits({ maxDepth: 3 }),
            projectId: "project_01",
          },
        },
        at,
      ),
    ).toThrow(expect.objectContaining({ code: "storage_conflict" }));
    expect(setGuard(database, { maxDepth: 4 }, "1").guard).toMatchObject({
      limits: limits({ maxDepth: 4 }),
      revision: "2",
    });
    expect(readProjectGuard(database, "project_01").revision).toBe("2");
  });
});

describe("fan-out guards", () => {
  let database: DatabaseSync;
  beforeEach(() => {
    database = makeSessionTestDatabase();
  });
  afterEach(() => {
    database.close();
  });

  it("records an operator's Session at depth 1 and refuses its child at the default depth limit", () => {
    const parent = create(database, "command_parent", { role: "orchestrator" });
    expect(readSessionLineage(database, parent.session.id)).toEqual({
      depth: 1,
      role: "orchestrator",
    });
    expect(() =>
      create(database, "command_child", { parentSessionId: parent.session.id }),
    ).toThrow(
      expect.objectContaining({
        code: "guard_depth_exceeded",
        message: expect.stringContaining("depth limit is 1"),
        retryable: false,
      }),
    );
    expect(count(database, "SELECT COUNT(*) AS count FROM sessions")).toBe(1);
  });

  it("admits children up to the depth and live-children limits and frees a slot when a child ends", () => {
    setGuard(database, { maxDepth: 2, maxLiveChildren: 2 });
    const parent = create(database, "command_parent", { role: "orchestrator" });
    const parentSessionId = parent.session.id;
    const first = create(database, "command_first", { parentSessionId });
    create(database, "command_second", { parentSessionId });
    expect(readSessionLineage(database, first.session.id)).toEqual({
      depth: 2,
      parentSessionId,
      role: "worker",
    });
    expect(() =>
      create(database, "command_third", { parentSessionId }),
    ).toThrow(
      expect.objectContaining({
        code: "guard_live_children_exceeded",
        message: expect.stringContaining("live children limit is 2"),
        retryable: true,
      }),
    );
    expect(() =>
      create(database, "command_grandchild", {
        parentSessionId: first.session.id,
      }),
    ).toThrow(expect.objectContaining({ code: "guard_depth_exceeded" }));
    database
      .prepare("UPDATE sessions SET state = 'stopped' WHERE session_id = ?")
      .run(first.session.id);
    expect(
      create(database, "command_third", { parentSessionId }).delivery,
    ).toBe("new");
  });

  it("refuses a child in another Workspace or of an ended parent", () => {
    setGuard(database, { maxDepth: 2 });
    const parent = create(database, "command_parent", { role: "orchestrator" });
    database
      .prepare("UPDATE sessions SET state = 'failed' WHERE session_id = ?")
      .run(parent.session.id);
    expect(() =>
      create(database, "command_child", {
        parentSessionId: parent.session.id,
      }),
    ).toThrow(expect.objectContaining({ code: "storage_conflict" }));
  });
});
