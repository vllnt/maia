import { describe, expect, it } from "vitest";

import {
  RECEIPT_LIST_FILTER_METHODS,
  RECEIPT_LIST_NON_FILTER_METHODS,
} from "../command-receipt/policy.js";
import { COORDINATOR_TOOL_OPERATIONS } from "../coordinator-tool/registry.js";
import { localNodeRequestPayloadSchema } from "../local-node/contract.js";
import { LOCAL_NODE_METHOD_EXPOSURE } from "../local-node/methods.js";

import {
  PORT_LEASE_ERROR_CODES,
  portLeaseAcquireParametersSchema as acquire,
  portLeaseAcquireResultSchema as acquireResult,
  portLeaseListParametersSchema as list,
  portLeaseListResultSchema as listResult,
  portLeaseReleaseParametersSchema as release,
  portLeaseReleaseResultSchema as releaseResult,
  portLeaseRenewParametersSchema as renew,
  portLeaseRenewResultSchema as renewResult,
  portLeaseSchema,
} from "./contract.js";

const lease = {
  expiresAt: "2026-10-01T12:15:00.000Z",
  grantedAt: "2026-10-01T12:00:00.000Z",
  leaseId: "port_lease_01",
  owner: { kind: "session", sessionId: "session_01" },
  ports: [41_000, 41_001],
  purpose: "dev-server",
  revision: "1",
  schemaVersion: "maia.port-lease/v1",
  state: "active",
  updatedAt: "2026-10-01T12:00:00.000Z",
} as const;
const receipt = {
  actorId: "actor_local_user",
  aggregateRevision: "1",
  commandId: "command_01",
  createdAt: "2026-10-01T12:00:00.000Z",
  eventCursor: "9",
  method: "port.lease.acquire",
  receiptId: "receipt_01",
  schemaVersion: 1,
  state: "succeeded",
  target: { id: "port_lease_01", type: "port_lease" },
  updatedAt: "2026-10-01T12:00:00.000Z",
} as const;

describe("port lease records", () => {
  it("accepts Session and principal owners with ended states and reasons", () => {
    expect(portLeaseSchema.parse(lease)).toEqual(lease);
    const free = {
      ...lease,
      owner: { kind: "principal", principalId: "client_local" },
      ports: [41_005],
    } as const;
    expect(portLeaseSchema.parse(free)).toEqual(free);
    [
      { endReason: "owner_released", state: "released" },
      { endReason: "session_ended", state: "released" },
      { endReason: "owner_missing", state: "released" },
      { endReason: "ttl_expired", state: "expired" },
    ].forEach((ending) => {
      expect(
        portLeaseSchema.safeParse({ ...lease, ...ending, revision: "2" })
          .success,
      ).toBe(true);
    });
  });

  it("rejects privileged, duplicate, excess or inconsistent leases", () => {
    [
      { ...lease, ports: [80] },
      { ...lease, ports: [65_536] },
      { ...lease, ports: [] },
      { ...lease, ports: [41_000, 41_000] },
      {
        ...lease,
        ports: Array.from({ length: 9 }, (_, index) => 41_000 + index),
      },
      { ...lease, purpose: "Dev Server" },
      { ...lease, revision: "0" },
      { ...lease, endReason: "owner_released" },
      { ...lease, state: "expired" },
      { ...lease, endReason: "ttl_expired", state: "released" },
      { ...lease, expiresAt: lease.grantedAt },
      { ...lease, owner: { kind: "session" } },
      { ...lease, pid: 42 },
    ].forEach((value) => {
      expect(portLeaseSchema.safeParse(value).success).toBe(false);
    });
  });
});

describe("port lease requests", () => {
  it("parses exact parameters with optional owner, count and preference", () => {
    const minimal = { commandId: "command_01", purpose: "web" } as const;
    expect(acquire.parse(minimal)).toEqual(minimal);
    const full = {
      ...minimal,
      count: 8,
      preferred: 41_010,
      sessionId: "session_01",
    } as const;
    expect(acquire.parse(full)).toEqual(full);
    const renewal = {
      commandId: "command_02",
      expectedRevision: "1",
      leaseId: "port_lease_01",
    } as const;
    expect(renew.parse(renewal)).toEqual(renewal);
    const releasing = {
      commandId: "command_03",
      leaseId: "port_lease_01",
    } as const;
    expect(release.parse(releasing)).toEqual(releasing);
    expect(list.parse({ limit: 100, sessionId: "session_01" })).toEqual({
      limit: 100,
      sessionId: "session_01",
    });
  });

  it("rejects unbounded counts, privileged preferences and caller authority", () => {
    [
      { commandId: "command_01", count: 0, purpose: "web" },
      { commandId: "command_01", count: 9, purpose: "web" },
      { commandId: "command_01", preferred: 443, purpose: "web" },
      { commandId: "command_01", purpose: "" },
      { commandId: "command_01", ports: [41_000], purpose: "web" },
      { commandId: "command_01", expiresAt: lease.expiresAt, purpose: "web" },
      { purpose: "web" },
    ].forEach((value) => {
      expect(acquire.safeParse(value).success).toBe(false);
    });
    expect(
      renew.safeParse({ commandId: "c", expectedRevision: "0", leaseId: "l" })
        .success,
    ).toBe(false);
    expect(release.safeParse({ leaseId: "l" }).success).toBe(false);
    expect(list.safeParse({ limit: 101 }).success).toBe(false);
    expect(list.safeParse({}).success).toBe(false);
  });

  it("is registered in the request union, exposure table, receipts and MCP tools", () => {
    expect(
      localNodeRequestPayloadSchema.safeParse({
        method: "port.lease.list",
        parameters: { limit: 1 },
      }).success,
    ).toBe(true);
    (
      [
        "port.lease.acquire",
        "port.lease.list",
        "port.lease.release",
        "port.lease.renew",
      ] as const
    ).forEach((method) => {
      expect(LOCAL_NODE_METHOD_EXPOSURE[method]).toBe("unsupported");
      expect(COORDINATOR_TOOL_OPERATIONS).toContain(method);
    });
    expect(RECEIPT_LIST_FILTER_METHODS).toEqual(
      expect.arrayContaining([
        "port.lease.acquire",
        "port.lease.release",
        "port.lease.renew",
      ]),
    );
    expect(RECEIPT_LIST_NON_FILTER_METHODS).toContain("port.lease.list");
    expect(PORT_LEASE_ERROR_CODES).toEqual([
      "port_lease_conflict",
      "port_lease_expired",
      "port_lease_not_found",
      "port_pool_exhausted",
    ]);
  });
});

describe("port lease results", () => {
  const acquired = {
    commandId: "command_01",
    delivery: "new",
    lease,
    method: "port.lease.acquire",
    receipt,
  } as const;

  it("binds acquire, renew and release receipts to the exact lease revision", () => {
    expect(acquireResult.parse(acquired)).toEqual(acquired);
    const renewed = {
      commandId: "command_02",
      delivery: "duplicate",
      expectedRevision: "1",
      lease: { ...lease, expiresAt: "2026-10-01T12:30:00.000Z", revision: "2" },
      method: "port.lease.renew",
      receipt: {
        ...receipt,
        aggregateRevision: "2",
        commandId: "command_02",
        method: "port.lease.renew",
      },
    } as const;
    expect(renewResult.parse(renewed)).toEqual(renewed);
    const released = {
      commandId: "command_03",
      delivery: "new",
      lease: {
        ...lease,
        endReason: "owner_released",
        revision: "3",
        state: "released",
      },
      method: "port.lease.release",
      receipt: {
        ...receipt,
        aggregateRevision: "3",
        commandId: "command_03",
        method: "port.lease.release",
      },
    } as const;
    expect(releaseResult.parse(released)).toEqual(released);
  });

  it("rejects receipts for another lease, method or revision", () => {
    [
      { ...acquired, receipt: { ...receipt, aggregateRevision: "2" } },
      { ...acquired, receipt: { ...receipt, method: "port.lease.renew" } },
      {
        ...acquired,
        receipt: { ...receipt, target: { id: "other", type: "port_lease" } },
      },
      { ...acquired, receipt: { ...receipt, commandId: "command_09" } },
      { ...acquired, lease: { ...lease, revision: "2" } },
    ].forEach((value) => {
      expect(acquireResult.safeParse(value).success).toBe(false);
    });
    expect(
      releaseResult.safeParse({ ...acquired, method: "port.lease.release" })
        .success,
    ).toBe(false);
  });

  it("lists active leases with one probe per port and a bounded cursor", () => {
    const page = {
      items: [
        {
          lease,
          probes: [
            { inUse: true, port: 41_000 },
            { inUse: false, port: 41_001 },
          ],
        },
      ],
      method: "port.lease.list",
      nextCursor: "port_lease_01",
      range: { end: 41_999, start: 41_000 },
    } as const;
    expect(listResult.parse(page)).toEqual(page);
    [
      { ...page, items: [] },
      { ...page, items: [page.items[0], page.items[0]] },
      { ...page, items: [{ ...page.items[0], probes: [] }] },
      {
        ...page,
        items: [
          {
            ...page.items[0],
            lease: {
              ...lease,
              endReason: "ttl_expired",
              revision: "2",
              state: "expired",
            },
          },
        ],
      },
      { ...page, range: { end: 41_000, start: 41_999 } },
    ].forEach((value) => {
      expect(listResult.safeParse(value).success).toBe(false);
    });
  });
});
