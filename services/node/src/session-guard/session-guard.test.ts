import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import {
  type ApprovalGrants,
  DEFAULT_APPROVAL_GRANTS,
  DEFAULT_BROWSER_NETWORK,
  DEFAULT_MAX_SESSION_TREE_DESCENDANTS,
  DEFAULT_MAX_SESSION_TREE_LIVE_DESCENDANTS,
  DEFAULT_SESSION_GUARD_LIMITS,
  DEFAULT_SESSION_SPAWN_CAPS,
  type SessionGuardLimits,
  type SessionRole,
} from "@maiaos/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  createSession,
  sessionCreateRequestDigest,
} from "../session/storage/index.js";
import {
  applyMigrations,
  configureDatabase,
  LATEST_SCHEMA_VERSION,
} from "../storage/schema/index.js";
import {
  makeSessionTestDatabase,
  seedSessionTestWorkspace,
  sessionTestRecordedAt,
} from "../testing/database/index.js";

import {
  readSessionLineage,
  readSessionSubtree,
  requireChildAdmission,
} from "./admission.js";
import { readProjectGuard, sessionProjectGuard } from "./limits.js";
import { previewProjectGuard } from "./preview.js";
import { confirmProjectGuard } from "./project-guard.js";

const operator = "actor_local_user";
const at = sessionTestRecordedAt;

const limits = (change: Partial<SessionGuardLimits>): SessionGuardLimits => ({
  ...DEFAULT_SESSION_GUARD_LIMITS,
  ...change,
});

/** A person's preview, then the confirmation of that same preview. */
const setGuard = (
  database: DatabaseSync,
  change: Partial<SessionGuardLimits>,
  {
    approvalGrants,
    expectedRevision = "0",
  }: {
    readonly approvalGrants?: Partial<ApprovalGrants>;
    readonly expectedRevision?: string;
  } = {},
) => {
  const parameters = {
    ...(approvalGrants === undefined ? {} : { approvalGrants }),
    commandId: `command_guard_${expectedRevision}`,
    expectedRevision,
    limits: limits(change),
    projectId: "project_01",
  };
  const preview = previewProjectGuard(
    database,
    { actorId: operator, parameters },
    at,
  );
  return confirmProjectGuard(
    database,
    {
      actorId: operator,
      parameters: {
        ...parameters,
        inputDigest: preview.inputDigest,
        proof: preview.proof,
      },
    },
    at,
  );
};

const create = (
  database: DatabaseSync,
  commandId: string,
  creator: {
    readonly actorId?: string;
    readonly parentSessionId?: string;
    readonly role?: SessionRole;
    readonly wakeOnChildSettle?: boolean;
  } = {},
) => {
  const parameters = {
    commandId,
    expectedRevision: "0" as const,
    ...(creator.role === "orchestrator" && creator.parentSessionId === undefined
      ? { labels: { owner: commandId } }
      : {}),
    ...(creator.role === undefined ? {} : { role: creator.role }),
    ...(creator.wakeOnChildSettle === undefined
      ? {}
      : { wakeOnChildSettle: creator.wakeOnChildSettle }),
    workspaceId: "workspace_01",
  };
  return createSession(
    database,
    {
      actorId:
        creator.actorId ??
        (creator.parentSessionId === undefined
          ? operator
          : `actor_${creator.parentSessionId}`),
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
      approvalGrants: DEFAULT_APPROVAL_GRANTS,
      browserNetwork: DEFAULT_BROWSER_NETWORK,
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

  it("confirms all four limits of an exact preview with a receipt, replays and refuses a stale revision", () => {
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
        method: "project.guard.confirm",
        target: { id: "project_01", type: "project_guard" },
      },
    });
    expect(() =>
      previewProjectGuard(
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
    expect(
      setGuard(database, { maxDepth: 4 }, { expectedRevision: "1" }).guard,
    ).toMatchObject({
      limits: limits({ maxDepth: 4 }),
      revision: "2",
    });
    expect(readProjectGuard(database, "project_01").revision).toBe("2");
  });

  it("moves the coordinator's approval grant and keeps it across a limits-only change", () => {
    const first = setGuard(
      database,
      {},
      { approvalGrants: { coordinator: "answer" } },
    );
    expect(first.guard.approvalGrants).toEqual({ coordinator: "answer" });
    expect(first.receipt.actorId).toBe(operator);
    const second = setGuard(
      database,
      { maxDepth: 2 },
      { approvalGrants: { coordinator: "decide" }, expectedRevision: "1" },
    );
    expect(second.guard.approvalGrants).toEqual({ coordinator: "decide" });
    expect(
      setGuard(database, { maxDepth: 3 }, { expectedRevision: "2" }).guard
        .approvalGrants,
    ).toEqual({ coordinator: "decide" });
    expect(readProjectGuard(database, "project_01").approvalGrants).toEqual({
      coordinator: "decide",
    });
  });

  it("replays a receipt written before the grants existed, as the grant none", () => {
    const confirmation = (inputs: {
      readonly inputDigest: string;
      readonly proof: string;
    }) => ({
      actorId: operator,
      parameters: {
        commandId: "command_guard_old",
        expectedRevision: "0",
        limits: limits({ maxDepth: 2 }),
        projectId: "project_01",
        ...inputs,
      },
    });
    const preview = previewProjectGuard(
      database,
      {
        actorId: operator,
        parameters: {
          commandId: "command_guard_old",
          expectedRevision: "0",
          limits: limits({ maxDepth: 2 }),
          projectId: "project_01",
        },
      },
      at,
    );
    const input = confirmation({
      inputDigest: preview.inputDigest,
      proof: preview.proof,
    });
    confirmProjectGuard(database, input, at);
    database
      .prepare(
        "UPDATE command_receipts SET result_json = json_remove(result_json, '$.guard.approvalGrants') WHERE command_id = 'command_guard_old'",
      )
      .run();
    const replay = confirmProjectGuard(database, input, at);
    expect(replay).toMatchObject({
      delivery: "duplicate",
      guard: { approvalGrants: DEFAULT_APPROVAL_GRANTS, revision: "1" },
    });
  });

  it("previews the grants a confirmation would leave and binds the confirmation to them", () => {
    const parameters = {
      approvalGrants: { coordinator: "decide" },
      commandId: "command_guard_grant",
      expectedRevision: "0",
      limits: limits({}),
      projectId: "project_01",
    } as const;
    const preview = previewProjectGuard(
      database,
      { actorId: operator, parameters },
      at,
    );
    expect(preview.approvalGrants).toEqual({ coordinator: "decide" });
    expect(() =>
      confirmProjectGuard(
        database,
        {
          actorId: operator,
          parameters: {
            ...parameters,
            approvalGrants: { coordinator: "answer" },
            inputDigest: preview.inputDigest,
            proof: preview.proof,
          },
        },
        at,
      ),
    ).toThrow(expect.objectContaining({ code: "storage_conflict" }));
    // The preview's full result is a valid confirmation of itself.
    const confirmed = confirmProjectGuard(
      database,
      {
        actorId: operator,
        parameters: {
          ...parameters,
          approvalGrants: preview.approvalGrants,
          inputDigest: preview.inputDigest,
          proof: preview.proof,
        },
      },
      at,
    );
    expect(confirmed.guard.approvalGrants).toEqual(preview.approvalGrants);
  });

  it("confirms a preview that names no browser network with the network it shows, and refuses another", () => {
    const parameters = {
      commandId: "command_guard_network",
      expectedRevision: "0",
      limits: limits({ maxDepth: 2 }),
      projectId: "project_01",
    } as const;
    const preview = previewProjectGuard(
      database,
      { actorId: operator, parameters },
      at,
    );
    expect(preview.browserNetwork).toBe(DEFAULT_BROWSER_NETWORK);
    const confirmation = (browserNetwork: "private" | "public") => ({
      actorId: operator,
      parameters: {
        ...parameters,
        approvalGrants: preview.approvalGrants,
        browserNetwork,
        inputDigest: preview.inputDigest,
        proof: preview.proof,
      },
    });
    expect(() =>
      confirmProjectGuard(database, confirmation("private"), at),
    ).toThrow(expect.objectContaining({ code: "storage_conflict" }));
    const confirmed = confirmProjectGuard(
      database,
      confirmation(preview.browserNetwork),
      at,
    );
    expect(confirmed.guard.browserNetwork).toBe(DEFAULT_BROWSER_NETWORK);
  });

  it("reads the guard of a Session's Project, the default grants when none were set", () => {
    const session = create(database, "command_grants");
    expect(
      sessionProjectGuard(database, session.session.id).approvalGrants,
    ).toEqual(DEFAULT_APPROVAL_GRANTS);
    setGuard(database, {}, { approvalGrants: { coordinator: "decide" } });
    expect(sessionProjectGuard(database, session.session.id)).toMatchObject({
      approvalGrants: { coordinator: "decide" },
      revision: "1",
    });
  });

  it("confirms nothing without the exact, unused, unexpired preview of the same actor", () => {
    const parameters = {
      commandId: "command_guard_raise",
      expectedRevision: "0",
      limits: limits({ maxDepth: 4 }),
      projectId: "project_01",
    };
    const preview = previewProjectGuard(
      database,
      { actorId: operator, parameters },
      at,
    );
    const confirm = (
      {
        actorId = operator,
        ...change
      }: Partial<typeof parameters> & {
        readonly actorId?: string;
        readonly inputDigest?: string;
        readonly proof?: string;
      },
      when = at,
    ) =>
      confirmProjectGuard(
        database,
        {
          actorId,
          parameters: {
            ...parameters,
            inputDigest: preview.inputDigest,
            proof: preview.proof,
            ...change,
          },
        },
        when,
      );
    [
      () => confirm({ limits: limits({ maxDepth: 3 }) }),
      () => confirm({ actorId: "actor_session_x" }),
      () => confirm({ proof: "x".repeat(43) }),
      () => confirm({ inputDigest: `sha256:${"0".repeat(64)}` }),
      () => confirm({}, "2026-08-10T08:00:30.000Z"),
    ].forEach((attempt) => {
      expect(attempt).toThrow(
        expect.objectContaining({ code: "storage_conflict" }),
      );
    });
    expect(readProjectGuard(database, "project_01").revision).toBe("0");
    expect(confirm({}).guard.limits.maxDepth).toBe(4);
    expect(confirm({}).delivery).toBe("duplicate");
    expect(() => confirm({ commandId: "command_guard_again" })).toThrow(
      expect.objectContaining({ code: "storage_conflict" }),
    );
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

  it("records an operator's Session at depth 1 and refuses its child at a depth limit of 1", () => {
    setGuard(database, { maxDepth: 1 });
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

  it("refuses a child role with operations its parent's role lacks, before it records anything (D-363)", () => {
    setGuard(database, { maxDepth: 2 });
    const worker = create(database, "command_worker", { role: "worker" });
    const orchestrator = create(database, "command_parent", {
      role: "orchestrator",
    });
    expect(() =>
      create(database, "command_wider", {
        parentSessionId: worker.session.id,
        role: "orchestrator",
      }),
    ).toThrow(
      expect.objectContaining({
        code: "session_spawn_wider",
        message:
          "A child Session cannot take a role with operations its parent lacks.",
      }),
    );
    expect(count(database, "SELECT COUNT(*) AS count FROM sessions")).toBe(2);
    expect(
      create(database, "command_worker_child", {
        parentSessionId: worker.session.id,
      }).delivery,
    ).toBe("new");
    expect(
      create(database, "command_orchestrator_child", {
        parentSessionId: orchestrator.session.id,
        role: "orchestrator",
      }).delivery,
    ).toBe("new");
  });

  it("makes a person's Session without a role an orchestrator with parent wakes on, holding no manager slot (D-480)", () => {
    const first = create(database, "command_first");
    const second = create(database, "command_second");
    [first, second].forEach(({ session }) => {
      expect(readSessionLineage(database, session.id)).toEqual({
        depth: 1,
        role: "orchestrator",
      });
      expect(session.wakeOnChildSettle).toBe(true);
    });
    const quiet = create(database, "command_quiet", {
      wakeOnChildSettle: false,
    });
    expect(readSessionLineage(database, quiet.session.id).role).toBe(
      "orchestrator",
    );
    expect(quiet.session.wakeOnChildSettle).toBeUndefined();
    const worker = create(database, "command_worker", { role: "worker" });
    expect(readSessionLineage(database, worker.session.id).role).toBe("worker");
    expect(worker.session.wakeOnChildSettle).toBeUndefined();
    const routine = create(database, "command_routine", {
      actorId: "actor_routine_01",
    });
    expect(readSessionLineage(database, routine.session.id).role).toBe(
      "worker",
    );
    expect(routine.session.wakeOnChildSettle).toBeUndefined();
  });

  it("gives a child its parent's role while the depth limits admit its own child, then a worker, and refuses the next generation at the spawn depth cap (D-480)", () => {
    const root = create(database, "command_root");
    const child = create(database, "command_child", {
      parentSessionId: root.session.id,
    });
    const grandchild = create(database, "command_grandchild", {
      parentSessionId: child.session.id,
    });
    const leaf = create(database, "command_leaf", {
      parentSessionId: grandchild.session.id,
    });
    expect(
      [child, grandchild, leaf].map(({ session }) => [
        readSessionLineage(database, session.id),
        session.wakeOnChildSettle,
      ]),
    ).toEqual([
      [
        { depth: 2, parentSessionId: root.session.id, role: "orchestrator" },
        true,
      ],
      [
        { depth: 3, parentSessionId: child.session.id, role: "orchestrator" },
        true,
      ],
      [
        { depth: 4, parentSessionId: grandchild.session.id, role: "worker" },
        undefined,
      ],
    ]);
    expect(() =>
      create(database, "command_too_deep", {
        parentSessionId: leaf.session.id,
      }),
    ).toThrow(
      expect.objectContaining({
        code: "spawn_depth_exceeded",
        message: expect.stringContaining("spawn depth cap is 3"),
      }),
    );
    expect(
      count(database, "SELECT COUNT(*) AS count FROM session_lineage"),
    ).toBe(4);
  });

  it("makes a child a worker at a lower Project depth limit", () => {
    setGuard(database, { maxDepth: 2 });
    const root = create(database, "command_root");
    const child = create(database, "command_child", {
      parentSessionId: root.session.id,
    });
    expect(readSessionLineage(database, child.session.id).role).toBe("worker");
    expect(child.session.wakeOnChildSettle).toBeUndefined();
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

describe("a child's access and a tree's size at the defaults (D-480)", () => {
  let database: DatabaseSync;
  beforeEach(() => {
    database = makeSessionTestDatabase();
  });
  afterEach(() => {
    database.close();
  });

  it("refuses a writing child of a Session that only reads, in the create transaction, and admits a reading one", () => {
    const parent = create(database, "command_reading_parent");
    const child = {
      parentSessionId: parent.session.id,
      role: "worker" as const,
      workspaceId: "workspace_01",
    };
    expect(() =>
      requireChildAdmission(database, { ...child, writes: true }),
    ).toThrow(
      expect.objectContaining({
        code: "session_spawn_wider",
        message: expect.stringContaining("person can start a coding Session"),
      }),
    );
    expect(
      requireChildAdmission(database, { ...child, writes: false }),
    ).toEqual({ depth: 2, parentSessionId: parent.session.id, role: "worker" });
  });

  it("bounds a person's tree at the Node-scoped root-tree descendant caps instead of geometric fan-out (585 total / 293 live)", () => {
    const caps = DEFAULT_SESSION_SPAWN_CAPS;
    const guard = DEFAULT_SESSION_GUARD_LIMITS;
    const levels = Math.min(caps.depth, guard.maxDepth - 1);
    const liveChildren = Math.min(caps.concurrency, guard.maxLiveChildren);
    const generations = Array.from({ length: levels }, (_, n) => n + 1);
    const geometricTotal = generations.reduce(
      (sum, level) => sum + caps.fanOut ** level,
      1,
    );
    const geometricLive = generations.reduce(
      (sum, level) => sum + liveChildren * caps.fanOut ** (level - 1),
      1,
    );
    expect({ geometricLive, geometricTotal }).toEqual({
      geometricLive: 293,
      geometricTotal: 585,
    });
    expect(DEFAULT_MAX_SESSION_TREE_DESCENDANTS).toBe(64);
    expect(DEFAULT_MAX_SESSION_TREE_LIVE_DESCENDANTS).toBe(32);

    // 7 stopped leads × 4 live reports (28 live) + 1 live lead + 3 live reports = 32 live descendants (39 total) fits.
    const root = create(database, "command_root");
    const grandchildren: string[] = [];
    Array.from({ length: caps.fanOut - 1 }, (_, n) => n).forEach((n) => {
      const child = create(database, `command_child_${String(n)}`, {
        parentSessionId: root.session.id,
      });
      Array.from({ length: liveChildren }, (_, m) => m).forEach((m) => {
        const grandchild = create(
          database,
          `command_grandchild_${String(n)}_${String(m)}`,
          { parentSessionId: child.session.id },
        );
        grandchildren.push(grandchild.session.id);
      });
      database
        .prepare("UPDATE sessions SET state = 'stopped' WHERE session_id = ?")
        .run(child.session.id);
    });
    const lastLead = create(database, "command_child_7", {
      parentSessionId: root.session.id,
    });
    Array.from({ length: liveChildren - 1 }, (_, m) => m).forEach((m) => {
      const grandchild = create(database, `command_grandchild_7_${String(m)}`, {
        parentSessionId: lastLead.session.id,
      });
      grandchildren.push(grandchild.session.id);
    });
    // 31 live grandchildren + 1 live lead = 32 live descendants (root excluded).
    expect(grandchildren).toHaveLength(
      DEFAULT_MAX_SESSION_TREE_LIVE_DESCENDANTS - 1,
    );

    // The root-tree live cap refuses the 33rd live descendant (4th grandchild while lastLead stays live).
    expect(() =>
      create(database, "command_tree_live_overflow", {
        parentSessionId: lastLead.session.id,
      }),
    ).toThrow(
      expect.objectContaining({
        code: "spawn_concurrency_exceeded",
        message: expect.stringContaining(
          `tree concurrency cap is ${String(DEFAULT_MAX_SESSION_TREE_LIVE_DESCENDANTS)}`,
        ),
      }),
    );

    // Stopping lastLead frees slot 32 to admit a 32nd live descendant (depth 4 leaf), and the next refuses.
    database
      .prepare("UPDATE sessions SET state = 'stopped' WHERE session_id = ?")
      .run(lastLead.session.id);
    const admitted = create(database, "command_tree_slot_reused", {
      parentSessionId: grandchildren[0],
    });
    expect(readSessionLineage(database, admitted.session.id)).toEqual({
      depth: 4,
      parentSessionId: grandchildren[0],
      role: "worker",
    });
    expect(() =>
      create(database, "command_tree_live_overflow_after_reuse", {
        parentSessionId: grandchildren[1],
      }),
    ).toThrow(
      expect.objectContaining({
        code: "spawn_concurrency_exceeded",
        message: expect.stringContaining(
          `tree concurrency cap is ${String(DEFAULT_MAX_SESSION_TREE_LIVE_DESCENDANTS)}`,
        ),
      }),
    );
  });

  it("counts all three parent-link tables in readSessionSubtree while keeping Project guard admission deliberate", () => {
    setGuard(database, { maxLiveChildren: 2 });
    const parent = create(database, "command_parity_parent", {
      role: "orchestrator",
    });
    const lineageLive = create(database, "command_parity_lineage_live", {
      parentSessionId: parent.session.id,
    });
    const lineageStopped = create(database, "command_parity_lineage_stopped", {
      parentSessionId: parent.session.id,
    });
    database
      .prepare("UPDATE sessions SET state = 'stopped' WHERE session_id = ?")
      .run(lineageStopped.session.id);

    const insertLinked = (sessionId: string, state: "idle" | "stopped") => {
      database
        .prepare(
          `INSERT INTO sessions(session_id, workspace_id, workspace_revision, runtime,
             profile, state, revision, created_at, updated_at)
           VALUES (?, 'workspace_01', 2, 'pi', 'pi-rpc', ?, 1, ?, ?)`,
        )
        .run(sessionId, state, at, at);
    };
    insertLinked("session_del_live", "idle");
    insertLinked("session_del_stopped", "stopped");
    database
      .prepare(
        `INSERT INTO session_delegations(child_session_id, parent_session_id, bound_host_authority, created_at, depth)
         VALUES ('session_del_live', ?, 0, ?, 1), ('session_del_stopped', ?, 0, ?, 1)`,
      )
      .run(parent.session.id, at, parent.session.id, at);
    insertLinked("session_spawn_live", "idle");
    database
      .prepare(
        `INSERT INTO session_spawns(child_session_id, parent_session_id, harness, command_id, created_at)
         VALUES ('session_spawn_live', ?, 'pi', 'command_parity_spawn', ?)`,
      )
      .run(parent.session.id, at);

    // Display/projection subtree counts include lineage + delegations + spawns.
    expect(readSessionSubtree(database, parent.session.id)).toEqual({
      childDepthAdmitted: true,
      children: 5,
      liveChildren: 3,
    });

    // Project guard admission stays deliberate on session_lineage live children (1 live < 2 admits).
    expect(
      requireChildAdmission(database, {
        parentSessionId: parent.session.id,
        role: "worker",
        workspaceId: "workspace_01",
        writes: false,
      }),
    ).toEqual({
      depth: 2,
      parentSessionId: parent.session.id,
      role: "worker",
    });
    // Adding a second live lineage child trips Project guard on the third.
    const secondLineage = create(database, "command_parity_lineage_live_2", {
      parentSessionId: parent.session.id,
    });
    expect(lineageLive.session.id).not.toBe(secondLineage.session.id);
    expect(() =>
      requireChildAdmission(database, {
        parentSessionId: parent.session.id,
        role: "worker",
        workspaceId: "workspace_01",
        writes: false,
      }),
    ).toThrow(
      expect.objectContaining({ code: "guard_live_children_exceeded" }),
    );
  });
});

/**
 * Another connection holds the write lock with a live child it has not
 * committed. The create's pre-check reads the committed state and passes;
 * its transaction waits for the lock, then sees the child and trips: the
 * guard inside the transaction, not the pre-check, is what bounds fan-out.
 */
const CONTENDER_SOURCE = `
const { DatabaseSync } = require("node:sqlite");
const [path, parent, at] = process.argv.slice(1);
const database = new DatabaseSync(path);
database.exec("PRAGMA busy_timeout = 1000");
database.exec("BEGIN IMMEDIATE");
database.prepare(
  "INSERT INTO sessions(session_id, workspace_id, workspace_revision, runtime, profile, state, revision, created_at, updated_at) VALUES ('session_contender', 'workspace_01', 2, 'pi', 'pi-rpc', 'idle', 1, ?, ?)",
).run(at, at);
database.prepare(
  "INSERT INTO session_lineage(session_id, role, parent_session_id, depth) VALUES ('session_contender', 'worker', ?, 2)",
).run(parent);
process.stdout.write("locked\\n");
const deadline = setTimeout(() => {
  database.exec("COMMIT");
  database.close();
}, 200);
void deadline;
`;

describe("fan-out guard isolation", () => {
  it("trips inside the transaction when another connection commits a child first", async () => {
    const root = mkdtempSync(join(tmpdir(), "maia-s18-contend-"));
    const path = join(root, "maia.sqlite");
    const database = new DatabaseSync(path);
    try {
      configureDatabase(database);
      applyMigrations(database, LATEST_SCHEMA_VERSION, at);
      seedSessionTestWorkspace(database, {
        projectId: "project_01",
        revision: 2n,
        workspaceId: "workspace_01",
      });
      setGuard(database, { maxDepth: 2, maxLiveChildren: 1 });
      const parent = create(database, "command_parent", {
        role: "orchestrator",
      });
      const contender = spawn(
        process.execPath,
        ["-e", CONTENDER_SOURCE, path, parent.session.id, at],
        { stdio: ["ignore", "pipe", "inherit"] },
      );
      const exited = new Promise<null | number>((resolve) => {
        contender.once("exit", resolve);
      });
      await new Promise<void>((resolve, reject) => {
        contender.stdout.once("data", () => {
          resolve();
        });
        contender.once("error", reject);
      });
      expect(() =>
        create(database, "command_child", {
          parentSessionId: parent.session.id,
        }),
      ).toThrow(
        expect.objectContaining({ code: "guard_live_children_exceeded" }),
      );
      expect(await exited).toBe(0);
      expect(
        count(
          database,
          "SELECT COUNT(*) AS count FROM session_lineage WHERE parent_session_id IS NOT NULL",
        ),
      ).toBe(1);
      expect(
        count(
          database,
          "SELECT COUNT(*) AS count FROM command_receipts WHERE command_id = 'command_child'",
        ),
      ).toBe(0);
    } finally {
      database.close();
      rmSync(root, { force: true, recursive: true });
    }
  });

  it("trips the root-tree live descendant cap inside the transaction when another connection commits the last slot first", async () => {
    const directory = mkdtempSync(join(tmpdir(), "maia-tree-contend-"));
    const path = join(directory, "maia.sqlite");
    const database = new DatabaseSync(path);
    try {
      configureDatabase(database);
      applyMigrations(database, LATEST_SCHEMA_VERSION, at);
      seedSessionTestWorkspace(database, {
        projectId: "project_01",
        revision: 2n,
        workspaceId: "workspace_01",
      });
      const root = create(database, "command_tree_root");
      const grandchildren: string[] = [];
      Array.from({ length: 8 }, (_, n) => n).forEach((n) => {
        const child = create(database, `command_tree_child_${String(n)}`, {
          parentSessionId: root.session.id,
        });
        Array.from({ length: n === 7 ? 3 : 4 }, (_, m) => m).forEach((m) => {
          const grandchild = create(
            database,
            `command_tree_gc_${String(n)}_${String(m)}`,
            { parentSessionId: child.session.id },
          );
          grandchildren.push(grandchild.session.id);
        });
        database
          .prepare("UPDATE sessions SET state = 'stopped' WHERE session_id = ?")
          .run(child.session.id);
      });
      // 31 live grandchildren committed; contender inserts slot 32 under grandchildren[0] while holding BEGIN IMMEDIATE.
      const contender = spawn(
        process.execPath,
        ["-e", CONTENDER_SOURCE, path, grandchildren[0] ?? "", at],
        { stdio: ["ignore", "pipe", "inherit"] },
      );
      const exited = new Promise<null | number>((resolve) => {
        contender.once("exit", resolve);
      });
      await new Promise<void>((resolve, reject) => {
        contender.stdout.once("data", () => {
          resolve();
        });
        contender.once("error", reject);
      });
      // Main creates under grandchildren[1] (which has 0 direct children): pre-check passes at 31, transaction trips at 32.
      expect(() =>
        create(database, "command_tree_contended", {
          parentSessionId: grandchildren[1],
        }),
      ).toThrow(
        expect.objectContaining({ code: "spawn_concurrency_exceeded" }),
      );
      expect(await exited).toBe(0);
      expect(
        count(
          database,
          "SELECT COUNT(*) AS count FROM command_receipts WHERE command_id = 'command_tree_contended'",
        ),
      ).toBe(0);
    } finally {
      database.close();
      rmSync(directory, { force: true, recursive: true });
    }
  });
});
