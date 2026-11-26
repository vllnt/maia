import { DatabaseSync } from "node:sqlite";

import { DEFAULT_SESSION_SPAWN_CAPS } from "@maiaos/protocol";
import { describe, expect, it } from "vitest";

import {
  applyMigrations,
  configureDatabase,
  LATEST_SCHEMA_VERSION,
} from "../../storage/schema/index.js";
import { seedSessionTestWorkspace } from "../../testing/database.js";

import {
  readSpawnCaps,
  readSpawnChildren,
  readSpawnDepth,
  requireSpawnCaps,
} from "./caps.js";

const now = "2026-11-25T10:00:00.000Z";

const migrated = (): DatabaseSync => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, LATEST_SCHEMA_VERSION, now);
  seedSessionTestWorkspace(database, {
    projectId: "project_01",
    revision: 1n,
    workspaceId: "workspace_01",
  });
  return database;
};

const insertSession = (
  database: DatabaseSync,
  sessionId: string,
  state = "idle",
): void => {
  database
    .prepare(
      `INSERT INTO sessions(session_id, workspace_id, workspace_revision, runtime,
         profile, state, revision, created_at, updated_at)
       VALUES (?, 'workspace_01', 1, 'pi', 'pi-rpc', ?, 1, ?, ?)`,
    )
    .run(sessionId, state, now, now);
};

/** Links `child` to a parent that may live elsewhere, at the depth its spawn recorded. */
const delegate = (
  database: DatabaseSync,
  child: string,
  link: { readonly depth: number; readonly parent: string },
): void => {
  const { depth, parent } = link;
  database
    .prepare(
      `INSERT INTO session_delegations(
         child_session_id, parent_session_id, bound_host_authority, created_at, depth
       ) VALUES (?, ?, 0, ?, ?)`,
    )
    .run(child, parent, now, depth);
};

const setCaps = (
  database: DatabaseSync,
  caps: { concurrency: number; depth: number; fanOut: number },
): void => {
  database
    .prepare(
      `INSERT INTO session_spawn_caps(stream, max_depth, max_fan_out, max_concurrency, updated_at)
       VALUES ('node', ?, ?, ?, ?)`,
    )
    .run(caps.depth, caps.fanOut, caps.concurrency, now);
  database
    .prepare(
      `INSERT INTO aggregate_revisions(aggregate_type, aggregate_id, revision)
       VALUES ('session-spawn-caps', 'node', 1)`,
    )
    .run();
};

const claim = (
  fields: Partial<{ depth: number; live: number; total: number }> = {},
) => ({
  children: { live: fields.live ?? 0, total: fields.total ?? 0 },
  depth: fields.depth ?? 0,
  role: "worker" as const,
  sessionId: "session_parent",
});

const refusal = (run: () => unknown) => {
  try {
    run();
  } catch (error) {
    return error as { code: string; message: string; retryable: boolean };
  }
  throw new Error("A refusal was expected.");
};

describe("spawn caps record", () => {
  it("reads the defaults at revision 0 until a person sets caps", () => {
    expect(readSpawnCaps(migrated())).toEqual({
      caps: DEFAULT_SESSION_SPAWN_CAPS,
      revision: "0",
      source: "default",
    });
    expect(DEFAULT_SESSION_SPAWN_CAPS).toEqual({
      concurrency: 4,
      depth: 3,
      fanOut: 8,
    });
  });

  it("reads the caps a person set with their revision, and refuses caps with none", () => {
    const database = migrated();
    setCaps(database, { concurrency: 2, depth: 5, fanOut: 16 });
    expect(readSpawnCaps(database)).toEqual({
      caps: { concurrency: 2, depth: 5, fanOut: 16 },
      revision: "1",
      source: "node",
      updatedAt: now,
    });
    database.exec("DELETE FROM aggregate_revisions");
    expect(refusal(() => readSpawnCaps(database)).code).toBe("storage_corrupt");
  });
});

describe("spawn standing on this Node", () => {
  it("counts no depth for a Session this Node does not hold", () => {
    expect(readSpawnDepth(migrated(), "session_elsewhere")).toBeUndefined();
  });

  it("walks the local chain and adds the depth a delegated ancestor recorded", () => {
    const database = migrated();
    [
      "session_root",
      "session_worker",
      "session_delegated",
      "session_spawned",
    ].forEach((id) => {
      insertSession(database, id);
    });
    database.exec(
      `INSERT INTO session_lineage(session_id, role, depth) VALUES ('session_root', 'orchestrator', 1);
       INSERT INTO session_lineage(session_id, role, parent_session_id, depth)
         VALUES ('session_worker', 'worker', 'session_root', 2);
       INSERT INTO session_spawns(child_session_id, parent_session_id, harness, command_id, created_at)
         VALUES ('session_spawned', 'session_delegated', 'pi', 'command_spawned', '${now}');`,
    );
    delegate(database, "session_delegated", {
      depth: 2,
      parent: "session_elsewhere",
    });
    expect(readSpawnDepth(database, "session_root")).toBe(0);
    expect(readSpawnDepth(database, "session_worker")).toBe(1);
    expect(readSpawnDepth(database, "session_delegated")).toBe(2);
    expect(readSpawnDepth(database, "session_spawned")).toBe(3);
  });

  it("counts every child of a parent and the ones that have not ended", () => {
    const database = migrated();
    insertSession(database, "session_a");
    insertSession(database, "session_b", "running");
    insertSession(database, "session_c", "stopped");
    insertSession(database, "session_d", "failed");
    ["session_a", "session_b", "session_c", "session_d"].forEach((child) => {
      delegate(database, child, { depth: 1, parent: "session_parent" });
    });
    expect(readSpawnChildren(database, "session_parent")).toEqual({
      live: 2,
      total: 4,
    });
    expect(readSpawnChildren(database, "session_none")).toEqual({
      live: 0,
      total: 0,
    });
  });
});

describe("spawn caps admission", () => {
  it("admits a child below every cap and returns the depth it takes", () => {
    expect(
      requireSpawnCaps(migrated(), claim({ depth: 2, live: 3, total: 7 })),
    ).toBe(3);
  });

  it.each([
    {
      cap: "depth",
      claimed: claim({ depth: 3 }),
      code: "spawn_depth_exceeded",
      message: /depth cap is 3/u,
      retryable: false,
    },
    {
      cap: "fan-out",
      claimed: claim({ total: 8 }),
      code: "spawn_fan_out_exceeded",
      message: /fan-out cap is 8/u,
      retryable: false,
    },
    {
      cap: "concurrency",
      claimed: claim({ live: 4, total: 4 }),
      code: "spawn_concurrency_exceeded",
      message: /concurrency cap is 4/u,
      retryable: true,
    },
  ] as const)(
    "refuses the next child past the $cap cap, naming the cap",
    ({ claimed, code, message, retryable }) => {
      const refused = refusal(() => requireSpawnCaps(migrated(), claimed));
      expect(refused).toMatchObject({ code, retryable });
      expect(refused.message).toMatch(message);
    },
  );

  it("holds a claim to what this Node sees, never lower", () => {
    const database = migrated();
    Array.from(
      { length: 8 },
      (_, index) => `session_child_${String(index)}`,
    ).forEach((child) => {
      insertSession(database, child, "stopped");
      delegate(database, child, { depth: 1, parent: "session_parent" });
    });
    expect(refusal(() => requireSpawnCaps(database, claim())).code).toBe(
      "spawn_fan_out_exceeded",
    );
  });

  it("adds the children the claim names on the other Nodes to the ones this Node holds", () => {
    const database = migrated();
    insertSession(database, "session_live");
    insertSession(database, "session_ended", "stopped");
    ["session_live", "session_ended"].forEach((child) => {
      delegate(database, child, { depth: 1, parent: "session_parent" });
    });
    expect(requireSpawnCaps(database, claim({ live: 2, total: 5 }))).toBe(1);
    expect(
      refusal(() => requireSpawnCaps(database, claim({ live: 3, total: 3 }))),
    ).toMatchObject({
      code: "spawn_concurrency_exceeded",
      message: expect.stringContaining("this Session has 4"),
    });
    expect(
      refusal(() => requireSpawnCaps(database, claim({ live: 0, total: 6 }))),
    ).toMatchObject({
      code: "spawn_fan_out_exceeded",
      message: expect.stringContaining("this Session has 8"),
    });
  });

  it("holds a claim to the depth this Node records for a parent it holds", () => {
    const database = migrated();
    insertSession(database, "session_parent");
    delegate(database, "session_parent", {
      depth: 3,
      parent: "session_elsewhere",
    });
    expect(refusal(() => requireSpawnCaps(database, claim())).code).toBe(
      "spawn_depth_exceeded",
    );
  });

  it("refuses a child of an orchestrator another Node holds, and admits one of an orchestrator it holds (D-346)", () => {
    const database = migrated();
    const orchestrator = { ...claim(), role: "orchestrator" as const };
    expect(
      refusal(() => requireSpawnCaps(database, orchestrator)),
    ).toMatchObject({
      code: "storage_conflict",
      message: expect.stringContaining("orchestrator on another Node"),
    });
    expect(requireSpawnCaps(database, claim())).toBe(1);
    insertSession(database, "session_parent");
    expect(requireSpawnCaps(database, orchestrator)).toBe(1);
  });

  it("applies the caps a person set", () => {
    const database = migrated();
    setCaps(database, { concurrency: 1, depth: 1, fanOut: 2 });
    expect(requireSpawnCaps(database, claim())).toBe(1);
    expect(
      refusal(() => requireSpawnCaps(database, claim({ depth: 1 }))).code,
    ).toBe("spawn_depth_exceeded");
    expect(
      refusal(() => requireSpawnCaps(database, claim({ live: 1, total: 1 })))
        .code,
    ).toBe("spawn_concurrency_exceeded");
  });
});
