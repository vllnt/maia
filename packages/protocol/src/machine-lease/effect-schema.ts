import * as Schema from "effect/Schema";

import {
  aggregateRevisionEffectSchema as revision,
  protocolIdentifierEffectSchema as identifier,
  recordedAtEffectSchema,
} from "../envelope/effect-schema.js";

import {
  MACHINE_LEASE_MIN_TTL_MS,
  MACHINE_LEASE_SCHEMA_VERSION,
  MACHINE_LEASE_TTL_MS,
  MAX_MACHINE_SPOOL_AGE_MS,
  MAX_MACHINE_SPOOL_BYTES,
  MAX_MACHINE_SPOOL_RECORDS,
} from "./policy.js";

const schemaVersionEffectSchema = Schema.Literal(MACHINE_LEASE_SCHEMA_VERSION);

export const machineAssignmentEffectSchema = Schema.Struct({
  activationId: identifier,
  agentSessionId: identifier,
  assignmentRevision: revision,
  capabilityRevision: revision,
  controlNodeId: identifier,
  environmentDigest: Schema.String.check(
    Schema.isPattern(/^sha256:[a-f0-9]{64}$/u),
  ),
  environmentId: identifier,
  environmentRevision: revision,
  leaseEpoch: revision,
  nodeId: identifier,
  projectId: identifier,
  registrationIncarnation: identifier,
  workerId: identifier,
  workerIncarnation: identifier,
});

const deadlineIsWithinTtl = (value: {
  readonly expiresAt: string;
  readonly issuedAt: string;
}): boolean => {
  const granted = Date.parse(value.expiresAt) - Date.parse(value.issuedAt);
  return granted >= MACHINE_LEASE_MIN_TTL_MS && granted <= MACHINE_LEASE_TTL_MS;
};

const leaseTimestampEffectSchema = recordedAtEffectSchema.check(
  Schema.isPattern(/^[^.]*(?:\.\d{1,3})?Z$/u),
);

export const machineLeaseGrantEffectSchema = Schema.Struct({
  acknowledgedThrough: revision,
  assignment: machineAssignmentEffectSchema,
  expiresAt: leaseTimestampEffectSchema,
  issuedAt: leaseTimestampEffectSchema,
  renewalSequence: revision,
  requestId: identifier,
  revocationRevision: revision,
  schemaVersion: schemaVersionEffectSchema,
}).check(
  Schema.makeFilter(deadlineIsWithinTtl, {
    expected:
      "a lease deadline between the minimum and the maximum lease TTL after issue",
  }),
);

const quotaCountEffectSchema = (maximum: number) =>
  Schema.Int.check(Schema.isBetween({ maximum, minimum: 0 }));

const spoolStatusFieldsEffectSchema = Schema.Struct({
  acknowledgedThrough: revision,
  admission: Schema.Literals(["open", "stopped"]),
  lastSequence: revision,
  oldestUnacknowledgedAgeMs: quotaCountEffectSchema(Number.MAX_SAFE_INTEGER),
  retainedBytes: quotaCountEffectSchema(MAX_MACHINE_SPOOL_BYTES),
  retainedRecords: quotaCountEffectSchema(MAX_MACHINE_SPOOL_RECORDS),
  truncatedThrough: revision,
});

type SpoolStatusValue = typeof spoolStatusFieldsEffectSchema.Type;

const sequencesAreOrdered = (value: SpoolStatusValue): boolean =>
  BigInt(value.truncatedThrough) <= BigInt(value.acknowledgedThrough) &&
  BigInt(value.acknowledgedThrough) <= BigInt(value.lastSequence);

const retainsEveryUntruncatedRecord = (value: SpoolStatusValue): boolean =>
  BigInt(value.lastSequence) - BigInt(value.truncatedThrough) ===
    BigInt(value.retainedRecords) &&
  (value.retainedRecords === 0) === (value.retainedBytes === 0);

const agesOnlyUnacknowledgedRecords = (value: SpoolStatusValue): boolean =>
  value.acknowledgedThrough !== value.lastSequence ||
  value.oldestUnacknowledgedAgeMs === 0;

const exhaustionStopsAdmission = (value: SpoolStatusValue): boolean =>
  value.admission === "stopped" ||
  (value.retainedBytes < MAX_MACHINE_SPOOL_BYTES &&
    value.retainedRecords < MAX_MACHINE_SPOOL_RECORDS &&
    value.oldestUnacknowledgedAgeMs < MAX_MACHINE_SPOOL_AGE_MS);

export const machineSpoolStatusEffectSchema =
  spoolStatusFieldsEffectSchema.check(
    Schema.makeFilter(sequencesAreOrdered, {
      expected:
        "spool sequences with truncation at or below acknowledgement and acknowledgement at or below the last record",
    }),
    Schema.makeFilter(retainsEveryUntruncatedRecord, {
      expected:
        "retained records and bytes that cover every record after the truncation point",
    }),
    Schema.makeFilter(agesOnlyUnacknowledgedRecords, {
      expected:
        "no oldest-unacknowledged age once every record is acknowledged",
    }),
    Schema.makeFilter(exhaustionStopsAdmission, {
      expected: "stopped admission once the spool reaches a quota or age limit",
    }),
  );

export const machineLeaseReportEffectSchema = Schema.Struct({
  appliedRenewalSequence: revision,
  appliedRequestId: identifier,
  assignment: machineAssignmentEffectSchema,
  observedRevocationRevision: revision,
  phase: Schema.Literals(["running", "stopping", "stopped"]),
  processEpoch: identifier,
  schemaVersion: schemaVersionEffectSchema,
  spool: machineSpoolStatusEffectSchema,
});
