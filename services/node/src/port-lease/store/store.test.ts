import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { it } from "@effect/vitest";
import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { afterEach, describe, expect } from "vitest";

import { reconcileSessionActivity } from "../../session/activity/index.js";
import {
  fakeProbe,
  insertSession,
  makeTestService,
  openPortLeaseDatabase,
  operator,
  setSessionState,
} from "../../testing/port-lease-database.js";

import type { PortLeaseRequest } from "./contract.js";

const nothing: null = JSON.parse("null");
const roots: string[] = [];
afterEach(() => {
  roots.splice(0).forEach((root) => {
    rmSync(root, { force: true, recursive: true });
  });
});

const acquire = (commandId: string, sessionId?: string): PortLeaseRequest => ({
  method: "port.lease.acquire",
  parameters: {
    commandId,
    purpose: "dev-server",
    ...(sessionId === undefined ? {} : { sessionId }),
  },
});

const leaseStates = (database: ReturnType<typeof openPortLeaseDatabase>) =>
  database
    .prepare(
      "SELECT lease_id AS leaseId, owner_id AS ownerId, state, end_reason AS reason, revision FROM leases ORDER BY sequence",
    )
    .all();

describe("durable port leases", () => {
  it.effect(
    "reconciles expired leases and gone or ended owners at Node start",
    () =>
      Effect.gen(function* () {
        const root = mkdtempSync(join(tmpdir(), "maia-port-lease-"));
        roots.push(root);
        const path = join(root, "node.sqlite");
        const before = openPortLeaseDatabase(path);
        ["session_live", "session_failed", "session_gone"].forEach((id) => {
          insertSession(before, id);
        });
        const first = yield* makeTestService({
          database: before,
          probe: fakeProbe().probe,
        });
        yield* first.execute(operator, acquire("c_old"));
        yield* TestClock.adjust("50 seconds");
        yield* first.execute(operator, acquire("c_live", "session_live"));
        yield* first.execute(operator, acquire("c_failed", "session_failed"));
        yield* first.execute(operator, acquire("c_gone", "session_gone"));
        yield* first.execute(operator, acquire("c_mine"));
        setSessionState(before, "session_failed", "failed");
        before.exec("PRAGMA foreign_keys = OFF");
        before
          .prepare("DELETE FROM sessions WHERE session_id = ?")
          .run("session_gone");
        before.close();

        yield* TestClock.adjust("20 seconds");
        const after = openPortLeaseDatabase(path);
        const restarted = yield* makeTestService({
          database: after,
          probe: fakeProbe().probe,
        });
        yield* restarted.reconcileAtStart;
        expect(leaseStates(after)).toEqual([
          {
            leaseId: "port_lease_1",
            ownerId: "client_local",
            reason: "ttl_expired",
            revision: 2,
            state: "expired",
          },
          {
            leaseId: "port_lease_2",
            ownerId: "session_live",
            reason: nothing,
            revision: 1,
            state: "active",
          },
          {
            leaseId: "port_lease_3",
            ownerId: "session_failed",
            reason: "session_ended",
            revision: 2,
            state: "released",
          },
          {
            leaseId: "port_lease_4",
            ownerId: "session_gone",
            reason: "owner_missing",
            revision: 2,
            state: "released",
          },
          {
            leaseId: "port_lease_5",
            ownerId: "client_local",
            reason: nothing,
            revision: 1,
            state: "active",
          },
        ]);
        expect(
          after
            .prepare(
              "SELECT event_type AS type, aggregate_sequence AS sequence FROM domain_events WHERE aggregate_type = 'port_lease' AND aggregate_id = 'port_lease_4' ORDER BY global_sequence",
            )
            .all(),
        ).toEqual([
          { sequence: 1, type: "port.lease.acquired" },
          { sequence: 2, type: "port.lease.released" },
        ]);
        // A lease ending notes its command; a later reconcile of Session activity names none.
        expect(
          reconcileSessionActivity(after, "2026-01-01T00:02:00.000Z"),
        ).toBeGreaterThan(0);
        expect(
          after
            .prepare(
              "SELECT command_id AS commandId FROM domain_events WHERE aggregate_type = 'session-activity' AND aggregate_id = 'session_live'",
            )
            .get()?.commandId,
        ).toBe(nothing);
        after.close();
      }),
  );

  it.effect("keeps one active holder per port in the database itself", () =>
    Effect.gen(function* () {
      const database = openPortLeaseDatabase();
      const service = yield* makeTestService({
        database,
        probe: fakeProbe().probe,
      });
      yield* service.execute(operator, acquire("c_1"));
      const duplicate = () =>
        database
          .prepare(
            "INSERT INTO leases(lease_id, position, kind, key, command_id, owner_kind, owner_id, purpose, state, revision, granted_at, expires_at, updated_at, node_epoch) SELECT 'other', 0, kind, key, command_id, owner_kind, owner_id, purpose, 'active', 1, granted_at, expires_at, updated_at, node_epoch FROM leases",
          )
          .run();
      expect(duplicate).toThrow(/UNIQUE constraint failed/u);
      expect(() =>
        database
          .prepare("UPDATE leases SET key = '41005', revision = revision + 1")
          .run(),
      ).toThrow(/immutable/u);
      expect(() => database.prepare("DELETE FROM leases").run()).toThrow(
        /never deleted/u,
      );
    }),
  );
});
