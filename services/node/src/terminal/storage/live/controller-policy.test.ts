import assert from "node:assert/strict";
import type { DatabaseSync } from "node:sqlite";

import { afterEach, describe, test } from "vitest";

import { makeSessionTestDatabase } from "../../../testing/database.js";

import {
  readControllerRequestRow,
  reconcileControllerPolicyInTransaction,
} from "./controller-policy.js";

const recordedAt = "2026-08-12T01:00:00.000Z";
const expiresAt = "2026-08-12T01:30:00.000Z";
const policyInput = {
  recordedAt,
  terminalGeneration: 1,
  terminalId: "terminal_policy",
};

const insertLiveTerminal = (database: DatabaseSync): void => {
  database
    .prepare(
      `INSERT INTO terminals(
        terminal_id, workspace_id, workspace_revision, platform,
        unavailability_code, state, revision, chunk_head, created_at, updated_at
      ) VALUES ('terminal_policy', 'workspace_01', 2, 'darwin',
        'terminal_containment_unsupported', 'unavailable', 1, 0, ?, ?)`,
    )
    .run(recordedAt, recordedAt);
  database
    .prepare(
      `INSERT INTO terminal_live_generations(
        terminal_id, generation, cleanup_state, created_at, updated_at
      ) VALUES ('terminal_policy', 1, 'pending', ?, ?)`,
    )
    .run(recordedAt, recordedAt);
  database
    .prepare(
      `INSERT INTO terminal_live_sessions(
        terminal_id, generation, state, cleanup_state, revision,
        columns, rows, created_at, updated_at
      ) VALUES ('terminal_policy', 1, 'creating', 'pending', 1, 80, 24, ?, ?)`,
    )
    .run(recordedAt, recordedAt);
  // The lifecycle trigger demands a mutation history this test does not need.
  database.exec("DROP TRIGGER terminal_live_sessions_lifecycle_update");
  database.exec(
    "UPDATE terminal_live_sessions SET state = 'running', revision = 2",
  );
};

type RequestFixture = {
  readonly expiresAt?: string;
  readonly id: string;
  readonly leaseMs?: number | string;
  readonly position?: number;
  readonly reason?: string;
  readonly requestedAt?: string;
  readonly state?: string;
};

const insertRequest = (database: DatabaseSync, row: RequestFixture): void => {
  database
    .prepare(
      `INSERT INTO terminal_live_controller_requests(
        controller_request_id, terminal_id, generation, command_id,
        state, position, denial_reason, requested_lease_ms, requested_at,
        expires_at, updated_at
      ) VALUES (?, 'terminal_policy', 1, ?, ?, ?, NULLIF(?, ''), ?, ?, ?, ?)`,
    )
    .run(
      row.id,
      `command_${row.id}`,
      row.state ?? "pending",
      row.position ?? 1,
      row.reason ?? "",
      row.leaseMs ?? 5000,
      row.requestedAt ?? recordedAt,
      row.expiresAt ?? expiresAt,
      recordedAt,
    );
};

const insertLease = (
  database: DatabaseSync,
  revision: number,
  expires: string,
): void => {
  database
    .prepare(
      `INSERT INTO terminal_live_controller_leases(
        lease_id, terminal_id, generation, epoch, revision, state,
        expires_at, created_at, updated_at
      ) VALUES ('lease_policy', 'terminal_policy', 1, 1, ?, 'active', ?, ?, ?)`,
    )
    .run(revision, expires, recordedAt, recordedAt);
};

const read = (database: DatabaseSync, id: string) =>
  readControllerRequestRow(database, "controller_request_id = ?", [id]);

const stateOf = (database: DatabaseSync, id: string): unknown =>
  database
    .prepare(
      "SELECT state FROM terminal_live_controller_requests WHERE controller_request_id = ?",
    )
    .get(id)?.state;

const corrupt = { code: "storage_corrupt" };

describe("live Terminal controller policy rows", () => {
  const opened: DatabaseSync[] = [];
  const open = (): DatabaseSync => {
    const database = makeSessionTestDatabase();
    opened.push(database);
    insertLiveTerminal(database);
    return database;
  };
  const openLoose = (): DatabaseSync => {
    const database = open();
    database.exec("PRAGMA ignore_check_constraints = ON");
    return database;
  };

  afterEach(() => {
    opened.splice(0).forEach((database) => {
      database.close();
    });
  });

  test("reads a stored request row as its schema type", () => {
    const database = open();
    insertRequest(database, { id: "request_ok" });
    const { reason, ...row } = read(database, "request_ok") ?? {};
    assert.equal(reason ?? "no reason", "no reason");
    assert.deepEqual(row, {
      expiresAt,
      id: "request_ok",
      position: 1,
      requestedAt: recordedAt,
      requestedLeaseMs: 5000,
      state: "pending",
      terminalGeneration: 1,
      terminalId: "terminal_policy",
    });
    assert.equal(read(database, "none"), undefined);
  });

  test("expires a lease, denies an expired request and renumbers positions on good rows", () => {
    const database = open();
    const later = { ...policyInput, recordedAt: "2026-08-12T02:00:00.000Z" };
    insertLease(database, 1, expiresAt);
    insertRequest(database, { id: "request_old", position: 3 });
    insertRequest(database, {
      expiresAt: "2026-08-12T03:00:00.000Z",
      id: "request_b",
      position: 6,
      requestedAt: "2026-08-12T01:10:00.000Z",
    });
    insertRequest(database, {
      expiresAt: "2026-08-12T03:00:00.000Z",
      id: "request_c",
      position: 8,
      requestedAt: "2026-08-12T01:20:00.000Z",
    });
    reconcileControllerPolicyInTransaction(database, later);
    const lease = database
      .prepare(
        "SELECT state, CAST(revision AS TEXT) AS revision FROM terminal_live_controller_leases",
      )
      .get();
    assert.deepEqual({ ...lease }, { revision: "2", state: "expired" });
    const old = read(database, "request_old");
    assert.equal(old?.state, "denied");
    assert.equal(old?.reason, "expired");
    assert.deepEqual(
      ["request_b", "request_c"].map((id) => {
        const row = read(database, id);
        return [row?.state, row?.position ?? 0];
      }),
      [
        ["ready", 0],
        ["pending", 1],
      ],
    );
  });

  test("fails closed on a request row with an unknown state", () => {
    const database = openLoose();
    insertRequest(database, { id: "request_bad", state: "bogus" });
    assert.throws(() => read(database, "request_bad"), corrupt);
  });

  test("fails closed on a request row with an invalid timestamp", () => {
    const database = openLoose();
    insertRequest(database, { expiresAt: "tomorrow", id: "request_time" });
    assert.throws(() => read(database, "request_time"), corrupt);
  });

  test("fails closed on a pending request at position 0", () => {
    const database = openLoose();
    insertRequest(database, { id: "request_zero", position: 0 });
    assert.throws(() => read(database, "request_zero"), corrupt);
  });

  test("fails closed on a denied request without a reason", () => {
    const database = openLoose();
    insertRequest(database, { id: "request_denied", state: "denied" });
    assert.throws(() => read(database, "request_denied"), corrupt);
  });

  test("fails closed on a denied request with an unknown reason", () => {
    const database = openLoose();
    insertRequest(database, {
      id: "request_reason",
      reason: "bogus",
      state: "denied",
    });
    assert.throws(() => read(database, "request_reason"), corrupt);
  });

  test("fails closed on an integer beyond the safe range", () => {
    const database = openLoose();
    insertRequest(database, {
      id: "request_big",
      leaseMs: 9_007_199_254_740_993n as unknown as number,
    });
    assert.throws(() => read(database, "request_big"), corrupt);
  });

  test("fails closed on a lease revision of 0 instead of advancing it", () => {
    const database = openLoose();
    insertLease(database, 0, "2026-08-12T01:00:00.000Z");
    assert.throws(() => {
      reconcileControllerPolicyInTransaction(database, policyInput);
    }, corrupt);
  });

  test("fails closed when a pending position is 0 during renumbering", () => {
    const database = openLoose();
    insertLease(database, 1, "2026-08-12T03:00:00.000Z");
    insertRequest(database, { id: "request_zero", position: 0 });
    assert.throws(() => {
      reconcileControllerPolicyInTransaction(database, policyInput);
    }, corrupt);
  });

  test("never promotes a pending request at position 0", () => {
    const database = openLoose();
    insertRequest(database, { id: "request_zero", position: 0 });
    assert.throws(() => {
      reconcileControllerPolicyInTransaction(database, policyInput);
    }, corrupt);
    assert.equal(stateOf(database, "request_zero"), "pending");
  });

  test("never promotes a pending request with an invalid timestamp", () => {
    const database = openLoose();
    insertRequest(database, { expiresAt: "tomorrow", id: "request_time" });
    assert.throws(() => {
      reconcileControllerPolicyInTransaction(database, policyInput);
    }, corrupt);
    assert.equal(stateOf(database, "request_time"), "pending");
  });

  test("never promotes a pending request with an unsafe lease duration", () => {
    const database = openLoose();
    insertRequest(database, {
      id: "request_big",
      leaseMs: 9_007_199_254_740_993n as unknown as number,
    });
    assert.throws(() => {
      reconcileControllerPolicyInTransaction(database, policyInput);
    }, corrupt);
  });
});
