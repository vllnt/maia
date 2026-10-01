import * as Schema from "effect/Schema";

import { aggregateRevisionEffectSchema } from "../aggregate/revision-effect-schema.js";
import { protocolIdentifierEffectSchema as id } from "../envelope/envelope-effect-schema.js";
import { recordedAtEffectSchema } from "../temporal/recorded-at.js";

export const PORT_LEASE_SCHEMA_VERSION = "maia.port-lease/v1";
/** Ports below this need privileges and belong to system services. */
export const MIN_PORT_LEASE_PORT = 1024;
export const MAX_PORT_LEASE_PORT = 65_535;
export const MAX_PORT_LEASE_COUNT = 8;
export const MAX_PORT_LEASE_PAGE_SIZE = 100;

export const portLeasePortEffectSchema = Schema.Int.check(
  Schema.isBetween({
    maximum: MAX_PORT_LEASE_PORT,
    minimum: MIN_PORT_LEASE_PORT,
  }),
);
export const portLeasePurposeEffectSchema = Schema.String.check(
  Schema.isPattern(/^[a-z0-9][a-z0-9._-]{0,63}$/u),
);
export const portLeaseRevisionEffectSchema =
  aggregateRevisionEffectSchema.check(Schema.isPattern(/^[1-9]\d*$/u));
export const portLeaseStateEffectSchema = Schema.Literals([
  "active",
  "expired",
  "released",
]);
/** Why an ended lease no longer holds its ports. */
export const portLeaseEndReasonEffectSchema = Schema.Literals([
  "owner_missing",
  "owner_released",
  "session_ended",
  "ttl_expired",
]);
export const portLeaseOwnerEffectSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("session"), sessionId: id }),
  Schema.Struct({ kind: Schema.Literal("principal"), principalId: id }),
]);

const uniquePorts = Schema.Array(portLeasePortEffectSchema).check(
  Schema.isLengthBetween(1, MAX_PORT_LEASE_COUNT),
  Schema.makeFilter((ports) => new Set(ports).size === ports.length, {
    expected: "unique ports",
  }),
);

const endMatchesState = (value: {
  readonly endReason?: string;
  readonly state: string;
}): boolean => {
  if (value.state === "active") return value.endReason === undefined;
  if (value.state === "expired") return value.endReason === "ttl_expired";
  return value.endReason !== undefined && value.endReason !== "ttl_expired";
};

export const portLeaseEffectSchema = Schema.Struct({
  endReason: Schema.optional(portLeaseEndReasonEffectSchema),
  expiresAt: recordedAtEffectSchema,
  grantedAt: recordedAtEffectSchema,
  leaseId: id,
  owner: portLeaseOwnerEffectSchema,
  ports: uniquePorts,
  purpose: portLeasePurposeEffectSchema,
  revision: portLeaseRevisionEffectSchema,
  schemaVersion: Schema.Literal(PORT_LEASE_SCHEMA_VERSION),
  state: portLeaseStateEffectSchema,
  updatedAt: recordedAtEffectSchema,
}).check(
  Schema.makeFilter(
    (value) =>
      endMatchesState(value) &&
      Date.parse(value.expiresAt) > Date.parse(value.grantedAt) &&
      Date.parse(value.updatedAt) >= Date.parse(value.grantedAt),
    { expected: "a consistent port lease lifecycle" },
  ),
);

export const portLeaseAcquireParametersEffectSchema = Schema.Struct({
  commandId: id,
  count: Schema.optional(
    Schema.Int.check(
      Schema.isBetween({ maximum: MAX_PORT_LEASE_COUNT, minimum: 1 }),
    ),
  ),
  preferred: Schema.optional(portLeasePortEffectSchema),
  purpose: portLeasePurposeEffectSchema,
  sessionId: Schema.optional(id),
});
export const portLeaseRenewParametersEffectSchema = Schema.Struct({
  commandId: id,
  expectedRevision: portLeaseRevisionEffectSchema,
  leaseId: id,
});
export const portLeaseReleaseParametersEffectSchema = Schema.Struct({
  commandId: id,
  leaseId: id,
});
export const portLeaseListParametersEffectSchema = Schema.Struct({
  afterCursor: Schema.optional(id),
  limit: Schema.Int.check(
    Schema.isBetween({ maximum: MAX_PORT_LEASE_PAGE_SIZE, minimum: 1 }),
  ),
  sessionId: Schema.optional(id),
});

export const portLeaseRequestEffectSchema = Schema.Union([
  Schema.Struct({
    method: Schema.Literal("port.lease.acquire"),
    parameters: portLeaseAcquireParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("port.lease.list"),
    parameters: portLeaseListParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("port.lease.release"),
    parameters: portLeaseReleaseParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("port.lease.renew"),
    parameters: portLeaseRenewParametersEffectSchema,
  }),
]);
