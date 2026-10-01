import type { InferRuntimeSchema } from "../runtime-schema/runtime-schema.js";
import { makeEffectRuntimeSchema } from "../runtime-schema/runtime-schema-effect.js";

import {
  MAX_PORT_LEASE_COUNT as maximumCount,
  MAX_PORT_LEASE_PAGE_SIZE as maximumPageSize,
  MAX_PORT_LEASE_PORT as maximumPort,
  MIN_PORT_LEASE_PORT as minimumPort,
  PORT_LEASE_SCHEMA_VERSION as schemaVersion,
  portLeaseAcquireParametersEffectSchema,
  portLeaseEffectSchema,
  portLeaseListParametersEffectSchema,
  portLeaseOwnerEffectSchema,
  portLeaseReleaseParametersEffectSchema,
  portLeaseRenewParametersEffectSchema,
} from "./effect-schema.js";
import {
  PORT_LEASE_AGGREGATE_TYPE as aggregateType,
  portLeaseAcquireResultEffectSchema,
  portLeaseListResultEffectSchema,
  portLeaseReleaseResultEffectSchema,
  portLeaseRenewResultEffectSchema,
} from "./result-effect-schema.js";

/** Typed failures every port lease client can branch on. */
export const PORT_LEASE_ERROR_CODES = [
  "port_lease_conflict",
  "port_lease_expired",
  "port_lease_not_found",
  "port_pool_exhausted",
] as const;
export type PortLeaseErrorCode = (typeof PORT_LEASE_ERROR_CODES)[number];

export const portLeaseSchema = makeEffectRuntimeSchema(portLeaseEffectSchema);
export type PortLease = InferRuntimeSchema<typeof portLeaseSchema>;
export const portLeaseOwnerSchema = makeEffectRuntimeSchema(
  portLeaseOwnerEffectSchema,
);
export type PortLeaseOwner = InferRuntimeSchema<typeof portLeaseOwnerSchema>;

export const portLeaseAcquireParametersSchema = makeEffectRuntimeSchema(
  portLeaseAcquireParametersEffectSchema,
);
export type PortLeaseAcquireParameters = InferRuntimeSchema<
  typeof portLeaseAcquireParametersSchema
>;
export const portLeaseRenewParametersSchema = makeEffectRuntimeSchema(
  portLeaseRenewParametersEffectSchema,
);
export type PortLeaseRenewParameters = InferRuntimeSchema<
  typeof portLeaseRenewParametersSchema
>;
export const portLeaseReleaseParametersSchema = makeEffectRuntimeSchema(
  portLeaseReleaseParametersEffectSchema,
);
export type PortLeaseReleaseParameters = InferRuntimeSchema<
  typeof portLeaseReleaseParametersSchema
>;
export const portLeaseListParametersSchema = makeEffectRuntimeSchema(
  portLeaseListParametersEffectSchema,
);
export type PortLeaseListParameters = InferRuntimeSchema<
  typeof portLeaseListParametersSchema
>;

export const portLeaseAcquireResultSchema = makeEffectRuntimeSchema(
  portLeaseAcquireResultEffectSchema,
);
export type PortLeaseAcquireResult = InferRuntimeSchema<
  typeof portLeaseAcquireResultSchema
>;
export const portLeaseRenewResultSchema = makeEffectRuntimeSchema(
  portLeaseRenewResultEffectSchema,
);
export type PortLeaseRenewResult = InferRuntimeSchema<
  typeof portLeaseRenewResultSchema
>;
export const portLeaseReleaseResultSchema = makeEffectRuntimeSchema(
  portLeaseReleaseResultEffectSchema,
);
export type PortLeaseReleaseResult = InferRuntimeSchema<
  typeof portLeaseReleaseResultSchema
>;
export const portLeaseListResultSchema = makeEffectRuntimeSchema(
  portLeaseListResultEffectSchema,
);
export type PortLeaseListResult = InferRuntimeSchema<
  typeof portLeaseListResultSchema
>;

// Keep public declarations independent of the private Effect schema module.
export const PORT_LEASE_SCHEMA_VERSION: "maia.port-lease/v1" = schemaVersion;
export const PORT_LEASE_AGGREGATE_TYPE: "port_lease" = aggregateType;
export const MIN_PORT_LEASE_PORT: number = minimumPort;
export const MAX_PORT_LEASE_PORT: number = maximumPort;
export const MAX_PORT_LEASE_COUNT: number = maximumCount;
export const MAX_PORT_LEASE_PAGE_SIZE: number = maximumPageSize;
