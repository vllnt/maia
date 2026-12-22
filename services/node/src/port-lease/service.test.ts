import { it } from "@effect/vitest";
import { Effect, Fiber, Semaphore } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import {
  fakeProbe,
  insertSession,
  makeTestService,
  openPortLeaseDatabase,
  operator,
  setSessionState,
} from "../testing/port-lease-database.js";

import { makePortLeaseService } from "./service.js";
import type { PortLeaseRequest, PortLeaseResult } from "./store/index.js";
import { makePortLeaseStore } from "./store/index.js";

const acquire = (
  commandId: string,
  parameters: Partial<
    Extract<PortLeaseRequest, { method: "port.lease.acquire" }>["parameters"]
  > = {},
): PortLeaseRequest => ({
  method: "port.lease.acquire",
  parameters: { commandId, purpose: "dev-server", ...parameters },
});
const release = (commandId: string, leaseId: string): PortLeaseRequest => ({
  method: "port.lease.release",
  parameters: { commandId, leaseId },
});
const renew = (
  commandId: string,
  leaseId: string,
  expectedRevision: string,
): PortLeaseRequest => ({
  method: "port.lease.renew",
  parameters: { commandId, expectedRevision, leaseId },
});
const list = (sessionId?: string): PortLeaseRequest => ({
  method: "port.lease.list",
  parameters: { limit: 100, ...(sessionId === undefined ? {} : { sessionId }) },
});

const noLiveSessions = Effect.sync((): ReadonlySet<string> => new Set());

const leaseOf = (result: PortLeaseResult) => {
  if (result.method === "port.lease.list")
    throw new TypeError("expected a lease mutation");
  return result.lease;
};
const itemsOf = (result: PortLeaseResult) => {
  if (result.method !== "port.lease.list")
    throw new TypeError("expected a lease list");
  return result.items;
};

const setup = (
  options: { readonly busy?: ReadonlySet<number>; readonly end?: number } = {},
) =>
  Effect.gen(function* () {
    const database = openPortLeaseDatabase();
    insertSession(database, "session_a");
    insertSession(database, "session_b");
    const probe = fakeProbe(options.busy);
    const service = yield* makeTestService({
      database,
      probe: probe.probe,
      range: { end: options.end ?? 41_009, start: 41_000 },
    });
    return { database, probe, service };
  });

describe("port lease grants", () => {
  it.effect("never grants one port to two concurrent acquires", () =>
    Effect.gen(function* () {
      const { service } = yield* setup();
      const results = yield* Effect.all(
        Array.from({ length: 5 }, (_, index) =>
          service.execute(
            operator,
            acquire(`command_${String(index)}`, { count: 2 }),
          ),
        ),
        { concurrency: "unbounded" },
      );
      const ports = results.flatMap((result) => leaseOf(result).ports);
      expect(new Set(ports).size).toBe(10);
      expect(ports.toSorted()).toEqual(
        Array.from({ length: 10 }, (_, index) => 41_000 + index),
      );
    }),
  );

  it.effect("reports exhaustion with leased and busy counts", () =>
    Effect.gen(function* () {
      const { service } = yield* setup({
        busy: new Set([41_002]),
        end: 41_002,
      });
      yield* service.execute(operator, acquire("command_1"));
      const failure = yield* Effect.flip(
        service.execute(operator, acquire("command_2", { count: 2 })),
      );
      expect(failure).toMatchObject({
        code: "port_pool_exhausted",
        message:
          "Only 1 of 2 requested ports are free in 41000-41002: 1 are leased and 1 probed ports are in use.",
        retryable: true,
      });
    }),
  );

  it.effect(
    "grants a free preferred port first and treats a taken one as a hint",
    () =>
      Effect.gen(function* () {
        const { service } = yield* setup({ busy: new Set([41_007]) });
        const preferred = leaseOf(
          yield* service.execute(
            operator,
            acquire("command_1", { count: 2, preferred: 41_005 }),
          ),
        );
        expect(preferred.ports).toEqual([41_005, 41_000]);
        const taken = leaseOf(
          yield* service.execute(
            operator,
            acquire("command_2", { preferred: 41_005 }),
          ),
        );
        expect(taken.ports).toEqual([41_001]);
        const busy = leaseOf(
          yield* service.execute(
            operator,
            acquire("command_3", { preferred: 41_007 }),
          ),
        );
        expect(busy.ports).toEqual([41_002]);
        const outside = leaseOf(
          yield* service.execute(
            operator,
            acquire("command_4", { preferred: 3000 }),
          ),
        );
        expect(outside.ports).toEqual([41_003]);
      }),
  );

  it.effect(
    "skips ports browsers block and fails clearly without a valid range",
    () =>
      Effect.gen(function* () {
        const database = openPortLeaseDatabase();
        const service = yield* makeTestService({
          database,
          probe: fakeProbe().probe,
          range: { end: 6670, start: 6665 },
        });
        const lease = leaseOf(
          yield* service.execute(operator, acquire("c_1", { preferred: 6666 })),
        );
        expect(lease.ports).toEqual([6670]);
        const unconfigured = yield* makePortLeaseService({
          probe: fakeProbe().probe,
          store: makePortLeaseStore({
            database,
            nodeEpoch: "instance_test",
            semaphore: yield* Semaphore.make(1),
          }),
        });
        const failure = yield* Effect.flip(
          unconfigured.execute(operator, acquire("c_2")),
        );
        expect(failure.code).toBe("configuration_invalid");
        expect(failure.message).toContain("node.port_range");
      }),
  );

  it.effect(
    "binds owners: the caller by default, an exact live Session otherwise",
    () =>
      Effect.gen(function* () {
        const { database, service } = yield* setup();
        const own = leaseOf(
          yield* service.execute(operator, acquire("command_1")),
        );
        expect(own.owner).toEqual({
          kind: "principal",
          principalId: "client_local",
        });
        const session = leaseOf(
          yield* service.execute(
            operator,
            acquire("command_2", { sessionId: "session_a" }),
          ),
        );
        expect(session.owner).toEqual({
          kind: "session",
          sessionId: "session_a",
        });
        const missing = yield* Effect.flip(
          service.execute(
            operator,
            acquire("command_3", { sessionId: "session_missing" }),
          ),
        );
        expect(missing.code).toBe("resource_not_found");
        setSessionState(database, "session_b", "stopped");
        const ended = yield* Effect.flip(
          service.execute(
            operator,
            acquire("command_4", { sessionId: "session_b" }),
          ),
        );
        expect(ended.code).toBe("port_lease_conflict");
      }),
  );

  it.effect(
    "replays a command id with the first receipt and rejects reuse",
    () =>
      Effect.gen(function* () {
        const { probe, service } = yield* setup();
        const first = yield* service.execute(operator, acquire("command_1"));
        const probes = probe.probed.length;
        const replay = yield* service.execute(operator, acquire("command_1"));
        expect(replay).toEqual({ ...first, delivery: "duplicate" });
        expect(probe.probed).toHaveLength(probes);
        const reuse = yield* Effect.flip(
          service.execute(operator, acquire("command_1", { purpose: "other" })),
        );
        expect(reuse.code).toBe("storage_conflict");
        const lease = leaseOf(first);
        const released = yield* service.execute(
          operator,
          release("command_2", lease.leaseId),
        );
        expect(
          yield* service.execute(operator, release("command_2", lease.leaseId)),
        ).toEqual({ ...released, delivery: "duplicate" });
      }),
  );
});

describe("port lease renewal and release", () => {
  it.effect("renews at the current revision and fails typed otherwise", () =>
    Effect.gen(function* () {
      const { service } = yield* setup();
      const lease = leaseOf(yield* service.execute(operator, acquire("c_1")));
      yield* TestClock.adjust("10 seconds");
      const renewed = leaseOf(
        yield* service.execute(operator, renew("c_2", lease.leaseId, "1")),
      );
      expect(renewed.revision).toBe("2");
      expect(Date.parse(renewed.expiresAt) - Date.parse(lease.expiresAt)).toBe(
        10_000,
      );
      const stale = yield* Effect.flip(
        service.execute(operator, renew("c_3", lease.leaseId, "1")),
      );
      expect(stale).toMatchObject({
        code: "port_lease_conflict",
        retryable: true,
      });
      const unknown = yield* Effect.flip(
        service.execute(operator, renew("c_4", "port_lease_x", "1")),
      );
      expect(unknown.code).toBe("port_lease_not_found");
      yield* service.execute(operator, release("c_5", lease.leaseId));
      const ended = yield* Effect.flip(
        service.execute(operator, renew("c_6", lease.leaseId, "3")),
      );
      expect(ended.code).toBe("port_lease_conflict");
    }),
  );

  it.effect("releases idempotently and frees the ports at once", () =>
    Effect.gen(function* () {
      const { service } = yield* setup({ end: 41_000 });
      const lease = leaseOf(yield* service.execute(operator, acquire("c_1")));
      const first = leaseOf(
        yield* service.execute(operator, release("c_2", lease.leaseId)),
      );
      expect(first).toMatchObject({
        endReason: "owner_released",
        revision: "2",
        state: "released",
      });
      const again = leaseOf(
        yield* service.execute(operator, release("c_3", lease.leaseId)),
      );
      expect(again).toMatchObject({
        endReason: "owner_released",
        revision: "3",
        state: "released",
      });
      const regranted = leaseOf(
        yield* service.execute(operator, acquire("c_4")),
      );
      expect(regranted.ports).toEqual([41_000]);
      const missing = yield* Effect.flip(
        service.execute(operator, release("c_5", "port_lease_x")),
      );
      expect(missing.code).toBe("port_lease_not_found");
    }),
  );
});

describe("automatic endings", () => {
  it.effect("expires unrenewed leases on the Effect clock", () =>
    Effect.gen(function* () {
      const { service } = yield* setup({ end: 41_000 });
      const lease = leaseOf(yield* service.execute(operator, acquire("c_1")));
      const loop = yield* Effect.forkChild(
        service.runReconciliation(noLiveSessions),
      );
      yield* TestClock.adjust("59 seconds");
      expect(itemsOf(yield* service.execute(operator, list()))).toHaveLength(1);
      yield* TestClock.adjust("2 seconds");
      const renewal = yield* Effect.flip(
        service.execute(operator, renew("c_2", lease.leaseId, "1")),
      );
      expect(renewal.code).toBe("port_lease_expired");
      const released = leaseOf(
        yield* service.execute(operator, release("c_3", lease.leaseId)),
      );
      expect(released).toMatchObject({
        endReason: "ttl_expired",
        revision: "3",
        state: "expired",
      });
      yield* Fiber.interrupt(loop);
    }),
  );

  it.effect("the reconciliation loop alone ends expired leases", () =>
    Effect.gen(function* () {
      const { database, service } = yield* setup();
      yield* service.execute(operator, acquire("c_1"));
      const loop = yield* Effect.forkChild(
        service.runReconciliation(noLiveSessions),
      );
      yield* TestClock.adjust("61 seconds");
      expect(
        database
          .prepare("SELECT state, end_reason AS reason FROM leases")
          .all(),
      ).toEqual([{ reason: "ttl_expired", state: "expired" }]);
      yield* Fiber.interrupt(loop);
    }),
  );

  it.effect("releases a Session's leases only once the Session has ended", () =>
    Effect.gen(function* () {
      const { database, service } = yield* setup();
      yield* service.execute(
        operator,
        acquire("c_1", { count: 2, sessionId: "session_a" }),
      );
      yield* service.execute(
        operator,
        acquire("c_2", { sessionId: "session_b" }),
      );
      expect(yield* service.leasedPorts("session_a")).toEqual([41_000, 41_001]);
      yield* service.releaseEndedSession("session_a");
      expect(yield* service.leasedPorts("session_a")).toEqual([41_000, 41_001]);
      setSessionState(database, "session_a", "stopped");
      yield* service.releaseEndedSession("session_a");
      expect(yield* service.leasedPorts("session_a")).toEqual([]);
      const remaining = itemsOf(yield* service.execute(operator, list()));
      expect(remaining.map((item) => item.lease.owner)).toEqual([
        { kind: "session", sessionId: "session_b" },
      ]);
      expect(
        itemsOf(yield* service.execute(operator, list("session_a"))),
      ).toEqual([]);
    }),
  );

  it.effect("never fails a launch: an unreadable store yields no ports", () =>
    Effect.gen(function* () {
      const { database, service } = yield* setup();
      yield* service.execute(
        operator,
        acquire("c_1", { sessionId: "session_a" }),
      );
      database.close();
      expect(yield* service.leasedPorts("session_a")).toEqual([]);
      yield* service.releaseEndedSession("session_a");
      yield* service.reconcileAtStart;
    }),
  );

  it.effect(
    "lists active leases by observing each port, never binding it",
    () =>
      Effect.gen(function* () {
        const { probe, service } = yield* setup({ busy: new Set([41_001]) });
        yield* service.execute(operator, acquire("c_1"));
        const granted = probe.probed.length;
        const page = yield* service.execute(operator, list());
        expect(page).toMatchObject({
          items: [{ probes: [{ inUse: false, port: 41_000 }] }],
          range: { end: 41_009, start: 41_000 },
        });
        expect(probe.probed).toHaveLength(granted);
        expect(probe.observed).toEqual([41_000]);
      }),
  );

  it.effect(
    "sweeps leases of an ended Session that holds no runtime slot",
    () =>
      Effect.gen(function* () {
        const { database, service } = yield* setup();
        yield* service.execute(
          operator,
          acquire("c_1", { sessionId: "session_a" }),
        );
        yield* service.execute(
          operator,
          acquire("c_2", { sessionId: "session_b" }),
        );
        setSessionState(database, "session_a", "stopped");
        setSessionState(database, "session_b", "failed");
        const live = new Set(["session_b"]);
        const loop = yield* Effect.forkChild(
          service.runReconciliation(Effect.sync(() => live)),
        );
        yield* TestClock.adjust("1 second");
        expect(yield* service.leasedPorts("session_a")).toEqual([]);
        expect(yield* service.leasedPorts("session_b")).toEqual([41_001]);
        live.clear();
        yield* TestClock.adjust("1 second");
        expect(yield* service.leasedPorts("session_b")).toEqual([]);
        yield* Fiber.interrupt(loop);
      }),
  );

  it.effect("a failing expiry never blocks a release", () =>
    Effect.gen(function* () {
      const { database, service } = yield* setup();
      const lease = leaseOf(yield* service.execute(operator, acquire("c_1")));
      database.exec(
        "CREATE TRIGGER test_expiry_fails BEFORE UPDATE OF state ON leases WHEN NEW.state = 'expired' BEGIN SELECT RAISE(ABORT, 'expiry fails'); END",
      );
      yield* TestClock.adjust("61 seconds");
      const released = leaseOf(
        yield* service.execute(operator, release("c_2", lease.leaseId)),
      );
      expect(released).toMatchObject({
        endReason: "owner_released",
        state: "released",
      });
    }),
  );

  it.effect("a clock stepping back never blocks a release or an expiry", () =>
    Effect.gen(function* () {
      const { service } = yield* setup();
      const first = leaseOf(yield* service.execute(operator, acquire("c_1")));
      const second = leaseOf(yield* service.execute(operator, acquire("c_2")));
      yield* TestClock.adjust("30 seconds");
      const renewed = leaseOf(
        yield* service.execute(operator, renew("c_3", first.leaseId, "1")),
      );
      yield* TestClock.setTime(10_000);
      const released = leaseOf(
        yield* service.execute(operator, release("c_4", first.leaseId)),
      );
      expect(released.updatedAt).toBe(renewed.updatedAt);
      yield* TestClock.setTime(70_000);
      const expired = leaseOf(
        yield* service.execute(operator, release("c_5", second.leaseId)),
      );
      expect(expired).toMatchObject({ endReason: "ttl_expired" });
    }),
  );
});
