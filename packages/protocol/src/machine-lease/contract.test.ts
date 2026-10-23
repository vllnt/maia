import { describe, expect, it } from "vitest";

import {
  MACHINE_CLOCK_ERROR_BUDGET_MS,
  MACHINE_HEARTBEAT_INTERVAL_MS,
  MACHINE_HEARTBEAT_MISS_LIMIT,
  MACHINE_LEASE_MIN_TTL_MS,
  MACHINE_LEASE_TTL_MS,
  MACHINE_MAX_ROUND_TRIP_MS,
  MACHINE_STOP_DEADLINE_MS,
  machineAssignmentSchema,
  machineLeaseGrantSchema,
  machineLeaseReportSchema,
  machineSpoolStatusSchema,
  MAX_MACHINE_SPOOL_AGE_MS,
  MAX_MACHINE_SPOOL_BYTES,
  MAX_MACHINE_SPOOL_RECORDS,
} from "./contract.js";
import * as policy from "./policy.js";

const assignment = {
  activationId: "activation_01",
  agentSessionId: "session_01",
  assignmentRevision: "4",
  capabilityRevision: "2",
  controlNodeId: "node_control",
  environmentDigest: `sha256:${"c".repeat(64)}`,
  environmentId: "workspace_01",
  environmentRevision: "7",
  leaseEpoch: "3",
  nodeId: "node_remote",
  projectId: "project_01",
  registrationIncarnation: "registration_01",
  workerId: "worker_01",
  workerIncarnation: "worker_incarnation_01",
};

const issuedAt = "2026-10-23T10:00:00.000Z";
const issuedMilliseconds = Date.parse(issuedAt);
const at = (offset: number): string =>
  new Date(issuedMilliseconds + offset).toISOString();

const grant = {
  acknowledgedThrough: "10",
  assignment,
  expiresAt: at(MACHINE_LEASE_TTL_MS),
  issuedAt,
  renewalSequence: "1",
  requestId: "request_01",
  revocationRevision: "5",
  schemaVersion: 1,
};

const spool = {
  acknowledgedThrough: "10",
  admission: "open",
  lastSequence: "12",
  oldestUnacknowledgedAgeMs: 1000,
  retainedBytes: 2048,
  retainedRecords: 4,
  truncatedThrough: "8",
};

const report = {
  appliedRenewalSequence: "1",
  appliedRequestId: "request_01",
  assignment,
  observedRevocationRevision: "5",
  phase: "running",
  processEpoch: "epoch_01",
  schemaVersion: 1,
  spool,
};

const accepts = (
  schema: { readonly safeParse: (value: unknown) => { success: boolean } },
  value: unknown,
): boolean => schema.safeParse(value).success;

describe("DF-08 L0 machine lease policy", () => {
  it("keeps the sourced heartbeat and a credited window that covers its misses", () => {
    expect(MACHINE_HEARTBEAT_INTERVAL_MS).toBe(5000);
    expect(MACHINE_HEARTBEAT_MISS_LIMIT).toBe(4);
    expect(
      MACHINE_LEASE_MIN_TTL_MS -
        MACHINE_MAX_ROUND_TRIP_MS -
        MACHINE_CLOCK_ERROR_BUDGET_MS,
    ).toBeGreaterThanOrEqual(
      MACHINE_HEARTBEAT_INTERVAL_MS * MACHINE_HEARTBEAT_MISS_LIMIT,
    );
    expect(MACHINE_STOP_DEADLINE_MS).toBeGreaterThan(0);
  });

  it("bounds a grant between a minimum and a maximum TTL", () => {
    expect(MACHINE_LEASE_MIN_TTL_MS).toBe(27_000);
    expect(MACHINE_LEASE_MIN_TTL_MS).toBeLessThanOrEqual(MACHINE_LEASE_TTL_MS);
  });

  it("names no reassignment or launch bound", () => {
    expect(
      Object.keys(policy).filter((name) => /REASSIGN|LAUNCH/u.test(name)),
    ).toEqual([]);
  });
});

describe("DF-08 L0 machine assignment", () => {
  it("accepts the fenced assignment and rejects a missing or extra field", () => {
    expect(machineAssignmentSchema.parse(assignment)).toEqual(assignment);
    Object.keys(assignment).forEach((field) => {
      const { [field]: _removed, ...without } = assignment as Record<
        string,
        string
      >;
      expect(accepts(machineAssignmentSchema, without)).toBe(false);
    });
    expect(accepts(machineAssignmentSchema, { ...assignment, extra: 1 })).toBe(
      false,
    );
    expect(
      accepts(machineAssignmentSchema, { ...assignment, leaseEpoch: "-1" }),
    ).toBe(false);
  });

  it("names the exact Project and environment revision by a content digest", () => {
    [
      `sha256:${"c".repeat(63)}`,
      `sha256:${"C".repeat(64)}`,
      "c".repeat(64),
      `sha512:${"c".repeat(64)}`,
      `x sha256:${"c".repeat(64)}`,
      `sha256:${"c".repeat(64)}0`,
      "",
    ].forEach((environmentDigest) => {
      expect(
        accepts(machineAssignmentSchema, { ...assignment, environmentDigest }),
      ).toBe(false);
    });
    expect(
      accepts(machineAssignmentSchema, { ...assignment, projectId: "" }),
    ).toBe(false);
    expect(
      accepts(machineAssignmentSchema, { ...assignment, environmentId: "" }),
    ).toBe(false);
  });
});

describe("DF-08 L0 machine lease grant", () => {
  it("accepts a grant whose authoritative deadline is within the TTL bounds", () => {
    expect(machineLeaseGrantSchema.parse(grant)).toEqual(grant);
    expect(
      accepts(machineLeaseGrantSchema, {
        ...grant,
        expiresAt: at(MACHINE_LEASE_MIN_TTL_MS),
      }),
    ).toBe(true);
  });

  it("rejects a zero, negative, too short or over-TTL deadline", () => {
    [0, -1, 1, MACHINE_LEASE_MIN_TTL_MS - 1, MACHINE_LEASE_TTL_MS + 1].forEach(
      (offset) => {
        expect(
          accepts(machineLeaseGrantSchema, {
            ...grant,
            expiresAt: at(offset),
          }),
        ).toBe(false);
      },
    );
  });

  it("accepts whole seconds and one to three fractional digits, and no finer precision", () => {
    ["2026-10-23T10:00:30Z", "2026-10-23T10:00:29.5Z"].forEach((expiresAt) => {
      expect(accepts(machineLeaseGrantSchema, { ...grant, expiresAt })).toBe(
        true,
      );
    });
    [
      "2026-10-23T10:00:30.000999Z",
      "2026-10-23T10:00:29.999999999Z",
      "2026-10-23T10:00:30.0000Z",
    ].forEach((expiresAt) => {
      expect(accepts(machineLeaseGrantSchema, { ...grant, expiresAt })).toBe(
        false,
      );
    });
    expect(
      accepts(machineLeaseGrantSchema, {
        ...grant,
        expiresAt: "2026-10-23T10:00:30.000Z",
        issuedAt: "2026-10-23T10:00:00.000999Z",
      }),
    ).toBe(false);
  });

  it("correlates by the Node's request ID, never a delivery ID", () => {
    const { requestId: _request, ...withoutRequest } = grant;
    expect(accepts(machineLeaseGrantSchema, withoutRequest)).toBe(false);
    expect(
      accepts(machineLeaseGrantSchema, {
        ...withoutRequest,
        deliveryId: "request_01",
      }),
    ).toBe(false);
    expect(accepts(machineLeaseGrantSchema, { ...grant, requestId: "" })).toBe(
      false,
    );
  });

  it("carries no launch or reassignment authority", () => {
    ["launch", "reassignAfter", "start", "operator"].forEach((field) => {
      expect(accepts(machineLeaseGrantSchema, { ...grant, [field]: 1 })).toBe(
        false,
      );
    });
    expect(
      accepts(machineLeaseGrantSchema, { ...grant, schemaVersion: 2 }),
    ).toBe(false);
  });
});

describe("DF-08 L0 machine lease report", () => {
  it("accepts every phase and rejects an unknown one", () => {
    ["running", "stopping", "stopped"].forEach((phase) => {
      expect(accepts(machineLeaseReportSchema, { ...report, phase })).toBe(
        true,
      );
    });
    expect(
      accepts(machineLeaseReportSchema, { ...report, phase: "unknown" }),
    ).toBe(false);
  });

  it("requires the process epoch and the revocation high-water mark", () => {
    const { processEpoch: _epoch, ...noEpoch } = report;
    const { observedRevocationRevision: _mark, ...noMark } = report;
    expect(accepts(machineLeaseReportSchema, noEpoch)).toBe(false);
    expect(accepts(machineLeaseReportSchema, noMark)).toBe(false);
  });

  it("names the applied grant by its request ID", () => {
    const { appliedRequestId: _applied, ...withoutApplied } = report;
    expect(accepts(machineLeaseReportSchema, withoutApplied)).toBe(false);
    expect(
      accepts(machineLeaseReportSchema, {
        ...withoutApplied,
        deliveryId: "request_01",
      }),
    ).toBe(false);
  });
});

describe("DF-08 L0 machine spool status", () => {
  it("accepts an empty spool and an open spool below every limit", () => {
    const empty = {
      acknowledgedThrough: "0",
      admission: "open",
      lastSequence: "0",
      oldestUnacknowledgedAgeMs: 0,
      retainedBytes: 0,
      retainedRecords: 0,
      truncatedThrough: "0",
    };
    expect(accepts(machineSpoolStatusSchema, empty)).toBe(true);
    expect(
      accepts(machineSpoolStatusSchema, {
        ...spool,
        lastSequence: String(MAX_MACHINE_SPOOL_RECORDS + 7),
        oldestUnacknowledgedAgeMs: MAX_MACHINE_SPOOL_AGE_MS - 1,
        retainedBytes: MAX_MACHINE_SPOOL_BYTES - 1,
        retainedRecords: MAX_MACHINE_SPOOL_RECORDS - 1,
      }),
    ).toBe(true);
  });

  it("stops admission at each limit and refuses to exceed the byte and record quota", () => {
    const atRecordQuota = {
      lastSequence: String(MAX_MACHINE_SPOOL_RECORDS + 8),
      retainedRecords: MAX_MACHINE_SPOOL_RECORDS,
    };
    [
      { retainedBytes: MAX_MACHINE_SPOOL_BYTES },
      atRecordQuota,
      { oldestUnacknowledgedAgeMs: MAX_MACHINE_SPOOL_AGE_MS },
    ].forEach((exhausted) => {
      expect(
        accepts(machineSpoolStatusSchema, { ...spool, ...exhausted }),
      ).toBe(false);
      expect(
        accepts(machineSpoolStatusSchema, {
          ...spool,
          ...exhausted,
          admission: "stopped",
        }),
      ).toBe(true);
    });
    [
      { retainedBytes: MAX_MACHINE_SPOOL_BYTES + 1 },
      {
        lastSequence: String(MAX_MACHINE_SPOOL_RECORDS + 9),
        retainedRecords: MAX_MACHINE_SPOOL_RECORDS + 1,
      },
    ].forEach((over) => {
      expect(
        accepts(machineSpoolStatusSchema, {
          ...spool,
          ...over,
          admission: "stopped",
        }),
      ).toBe(false);
    });
  });

  it("refuses a spool whose unacknowledged records left no retained evidence", () => {
    const lostEvidence = {
      acknowledgedThrough: "0",
      admission: "open",
      lastSequence: "10001",
      oldestUnacknowledgedAgeMs: 0,
      retainedBytes: 0,
      retainedRecords: 0,
      truncatedThrough: "0",
    };
    [
      lostEvidence,
      { ...spool, retainedRecords: 0 },
      { ...spool, retainedBytes: 0 },
      { ...spool, retainedBytes: 0, retainedRecords: 0 },
    ].forEach((inconsistent) => {
      expect(accepts(machineSpoolStatusSchema, inconsistent)).toBe(false);
    });
  });

  it("ties the retained record count to the sequences", () => {
    [3, 5, 12].forEach((retainedRecords) => {
      expect(
        accepts(machineSpoolStatusSchema, { ...spool, retainedRecords }),
      ).toBe(false);
    });
    expect(
      accepts(machineSpoolStatusSchema, {
        ...spool,
        acknowledgedThrough: "12",
        oldestUnacknowledgedAgeMs: 0,
      }),
    ).toBe(true);
    expect(
      accepts(machineSpoolStatusSchema, {
        ...spool,
        acknowledgedThrough: "12",
        oldestUnacknowledgedAgeMs: 0,
        retainedBytes: 0,
        retainedRecords: 0,
        truncatedThrough: "12",
      }),
    ).toBe(true);
  });

  it("reports no age once every record is acknowledged", () => {
    const drained = {
      ...spool,
      acknowledgedThrough: "12",
      retainedBytes: 0,
      retainedRecords: 0,
      truncatedThrough: "12",
    };
    expect(
      accepts(machineSpoolStatusSchema, {
        ...drained,
        oldestUnacknowledgedAgeMs: 0,
      }),
    ).toBe(true);
    expect(
      accepts(machineSpoolStatusSchema, {
        ...drained,
        oldestUnacknowledgedAgeMs: 1,
      }),
    ).toBe(false);
  });

  it("never truncates past the acknowledgement or acknowledges past the last record", () => {
    expect(
      accepts(machineSpoolStatusSchema, {
        ...spool,
        retainedRecords: 2,
        truncatedThrough: "10",
      }),
    ).toBe(true);
    expect(
      accepts(machineSpoolStatusSchema, {
        ...spool,
        retainedRecords: 1,
        truncatedThrough: "11",
      }),
    ).toBe(false);
    expect(
      accepts(machineSpoolStatusSchema, {
        ...spool,
        acknowledgedThrough: "13",
      }),
    ).toBe(false);
  });
});
