import { DatabaseSync } from "node:sqlite";

import {
  DEFAULT_MAX_SESSION_TREE_DESCENDANTS,
  DEFAULT_MAX_SESSION_TREE_LIVE_DESCENDANTS,
  DEFAULT_SESSION_SPAWN_CAPS,
} from "@maiaos/protocol";
import { describe, expect, it } from "vitest";

import {
  applyMigrations,
  configureDatabase,
  LATEST_SCHEMA_VERSION,
} from "../../storage/schema/index.js";
import { seedSessionTestWorkspace } from "../../testing/database/index.js";

import {
  readSpawnCaps,
  readSpawnChildren,
  readSpawnDepth,
  readTreeDescendants,
  requireResumeSlot,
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

const insertLineage = (
  database: DatabaseSync,
  sessionId: string,
  lineage: {
    readonly depth: number;
    readonly parentSessionId?: string;
    readonly role?: "orchestrator" | "worker";
  },
): void => {
  const { depth, parentSessionId, role = "orchestrator" } = lineage;
  if (parentSessionId === undefined) {
    database
      .prepare(
        "INSERT INTO session_lineage(session_id, role, depth) VALUES (?, ?, ?)",
      )
      .run(sessionId, role, depth);
    return;
  }
  database
    .prepare(
      "INSERT INTO session_lineage(session_id, role, parent_session_id, depth) VALUES (?, ?, ?, ?)",
    )
    .run(sessionId, role, parentSessionId, depth);
};

const insertSpawn = (
  database: DatabaseSync,
  child: string,
  parent: string,
): void => {
  database
    .prepare(
      `INSERT INTO session_spawns(child_session_id, parent_session_id, harness, command_id, created_at)
       VALUES (?, ?, 'pi', ?, ?)`,
    )
    .run(child, parent, `command_spawn_${child}`, now);
};

describe("Node-scoped root-tree descendant caps and cycle guard", () => {
  it("admits up to the total tree descendant cap (excluding root) and refuses N+1 across all three link tables", () => {
    const database = migrated();
    setCaps(database, { concurrency: 64, depth: 8, fanOut: 64 });
    insertSession(database, "session_root", "idle");
    insertLineage(database, "session_root", { depth: 1 });
    insertSession(database, "session_branch", "stopped");
    insertLineage(database, "session_branch", {
      depth: 2,
      parentSessionId: "session_root",
    });
    // Seed 62 more stopped descendants (63 total, excluding root) mixing lineage, spawns and delegations.
    Array.from(
      { length: DEFAULT_MAX_SESSION_TREE_DESCENDANTS - 2 },
      (_, offset) => offset + 1,
    ).forEach((index) => {
      const id = `session_desc_${String(index)}`;
      insertSession(database, id, "stopped");
      if (index % 3 === 0) insertSpawn(database, id, "session_branch");
      else if (index % 3 === 1)
        delegate(database, id, { depth: 2, parent: "session_branch" });
      else
        insertLineage(database, id, {
          depth: 3,
          parentSessionId: "session_branch",
          role: "worker",
        });
    });
    expect(readTreeDescendants(database, "session_branch")).toEqual({
      live: 0,
      total: DEFAULT_MAX_SESSION_TREE_DESCENDANTS - 1,
    });
    const branchClaim = {
      children: { live: 0, total: 0 },
      depth: 1,
      role: "orchestrator" as const,
      sessionId: "session_branch",
    };
    expect(requireSpawnCaps(database, branchClaim)).toBe(2);
    insertSession(database, "session_desc_last", "stopped");
    insertLineage(database, "session_desc_last", {
      depth: 3,
      parentSessionId: "session_branch",
      role: "worker",
    });
    expect(readTreeDescendants(database, "session_branch")).toEqual({
      live: 0,
      total: DEFAULT_MAX_SESSION_TREE_DESCENDANTS,
    });
    const refused = refusal(() => requireSpawnCaps(database, branchClaim));
    expect(refused).toMatchObject({
      code: "spawn_fan_out_exceeded",
      retryable: false,
    });
    expect(refused.message).toContain(
      String(DEFAULT_MAX_SESSION_TREE_DESCENDANTS),
    );
  });

  it("admits up to the live tree descendant cap, refuses N+1 on create and resume, and reuses a slot when a descendant ends", () => {
    const database = migrated();
    setCaps(database, { concurrency: 64, depth: 8, fanOut: 64 });
    insertSession(database, "session_root", "idle");
    insertLineage(database, "session_root", { depth: 1 });
    insertSession(database, "session_branch_a", "idle");
    insertLineage(database, "session_branch_a", {
      depth: 2,
      parentSessionId: "session_root",
    });
    insertSession(database, "session_branch_b", "idle");
    insertLineage(database, "session_branch_b", {
      depth: 2,
      parentSessionId: "session_root",
    });
    // 2 live branches + 29 live leaves = 31 live descendants (root excluded).
    Array.from(
      { length: DEFAULT_MAX_SESSION_TREE_LIVE_DESCENDANTS - 3 },
      (_, offset) => offset + 1,
    ).forEach((index) => {
      const id = `session_live_${String(index)}`;
      insertSession(database, id, "idle");
      insertLineage(database, id, {
        depth: 3,
        parentSessionId: "session_branch_a",
        role: "worker",
      });
    });
    insertSession(database, "session_stopped_leaf", "stopped");
    insertLineage(database, "session_stopped_leaf", {
      depth: 3,
      parentSessionId: "session_branch_b",
      role: "worker",
    });
    const branchBClaim = {
      children: { live: 0, total: 0 },
      depth: 1,
      role: "orchestrator" as const,
      sessionId: "session_branch_b",
    };
    expect(readTreeDescendants(database, "session_branch_b")).toEqual({
      live: DEFAULT_MAX_SESSION_TREE_LIVE_DESCENDANTS - 1,
      total: DEFAULT_MAX_SESSION_TREE_LIVE_DESCENDANTS,
    });
    expect(requireSpawnCaps(database, branchBClaim)).toBe(2);

    // Fill slot 32.
    insertSession(database, "session_live_last", "idle");
    insertLineage(database, "session_live_last", {
      depth: 3,
      parentSessionId: "session_branch_a",
      role: "worker",
    });
    expect(readTreeDescendants(database, "session_branch_b").live).toBe(
      DEFAULT_MAX_SESSION_TREE_LIVE_DESCENDANTS,
    );
    expect(
      refusal(() => requireSpawnCaps(database, branchBClaim)),
    ).toMatchObject({
      code: "spawn_concurrency_exceeded",
      retryable: true,
    });
    // Resuming an ended child under branch_b (which has 0 live direct children) also trips the live tree cap.
    expect(
      refusal(() => {
        requireResumeSlot(database, "session_branch_b", {
          inferLocalParent: true,
        });
      }),
    ).toMatchObject({
      code: "spawn_concurrency_exceeded",
      retryable: true,
    });

    // Ending one live descendant frees a slot for both create and resume.
    database
      .prepare("UPDATE sessions SET state = 'stopped' WHERE session_id = ?")
      .run("session_live_last");
    expect(requireSpawnCaps(database, branchBClaim)).toBe(2);
    expect(() => {
      requireResumeSlot(database, "session_branch_b", {
        inferLocalParent: true,
      });
    }).not.toThrow();
  });

  it("fails closed on parent-link cycles while preserving the 64-hop depth guard and recorded delegated depth", () => {
    const database = migrated();
    // 1. Two-node lineage cycle fails closed on depth walk and tree walk.
    insertSession(database, "session_cycle_a");
    insertSession(database, "session_cycle_b");
    insertLineage(database, "session_cycle_a", {
      depth: 2,
      parentSessionId: "session_cycle_b",
    });
    insertLineage(database, "session_cycle_b", {
      depth: 2,
      parentSessionId: "session_cycle_a",
    });
    expect(
      refusal(() => readSpawnDepth(database, "session_cycle_a")).code,
    ).toBe("storage_corrupt");
    expect(
      refusal(() => readTreeDescendants(database, "session_cycle_a")).code,
    ).toBe("storage_corrupt");
    expect(
      refusal(() =>
        requireSpawnCaps(database, {
          children: { live: 0, total: 0 },
          depth: 0,
          role: "orchestrator",
          sessionId: "session_cycle_a",
        }),
      ).code,
    ).toBe("storage_corrupt");

    // 2. Two-node cycle in session_spawns fails closed.
    insertSession(database, "session_spawn_a");
    insertSession(database, "session_spawn_b");
    insertSpawn(database, "session_spawn_a", "session_spawn_b");
    insertSpawn(database, "session_spawn_b", "session_spawn_a");
    expect(
      refusal(() => readSpawnDepth(database, "session_spawn_a")).code,
    ).toBe("storage_corrupt");
    expect(
      refusal(() => readTreeDescendants(database, "session_spawn_a")).code,
    ).toBe("storage_corrupt");

    // 3. Cycle through session_delegations preserves recorded depth in readSpawnDepth,
    //    yet fails closed on tree root walk during spawn/resume admission.
    insertSession(database, "session_del_a");
    insertSession(database, "session_del_b");
    delegate(database, "session_del_a", { depth: 1, parent: "session_del_b" });
    delegate(database, "session_del_b", { depth: 1, parent: "session_del_a" });
    expect(readSpawnDepth(database, "session_del_a")).toBe(1);
    expect(
      refusal(() => readTreeDescendants(database, "session_del_a")).code,
    ).toBe("storage_corrupt");

    // 4. 64-hop non-cyclic chain stops at 64 in readSpawnDepth.
    Array.from({ length: 66 }, (_, index) => index).forEach((index) => {
      const id = `session_chain_${String(index)}`;
      insertSession(database, id);
      if (index > 0)
        insertSpawn(database, id, `session_chain_${String(index - 1)}`);
    });
    expect(readSpawnDepth(database, "session_chain_65")).toBe(64);
  });
});
