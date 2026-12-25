import { MACHINE_LEASE_TTL_MS } from "../contract.js";

export const assignment = {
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
export const at = (offset: number): string =>
  new Date(issuedMilliseconds + offset).toISOString();

export const grant = {
  acknowledgedThrough: "10",
  assignment,
  expiresAt: at(MACHINE_LEASE_TTL_MS),
  issuedAt,
  renewalSequence: "1",
  requestId: "request_01",
  revocationRevision: "5",
  schemaVersion: 1,
};

export const spool = {
  acknowledgedThrough: "10",
  admission: "open",
  lastSequence: "12",
  oldestUnacknowledgedAgeMs: 1000,
  retainedBytes: 2048,
  retainedRecords: 4,
  truncatedThrough: "8",
};

export const report = {
  appliedRenewalSequence: "1",
  appliedRequestId: "request_01",
  assignment,
  observedRevocationRevision: "5",
  phase: "running",
  processEpoch: "epoch_01",
  schemaVersion: 1,
  spool,
};

export const accepts = (
  schema: { readonly safeParse: (value: unknown) => { success: boolean } },
  value: unknown,
): boolean => schema.safeParse(value).success;
