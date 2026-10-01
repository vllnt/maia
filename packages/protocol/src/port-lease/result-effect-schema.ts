import * as Schema from "effect/Schema";

import { commandReceiptEffectSchema } from "../command-receipt/effect-schema.js";
import { protocolIdentifierEffectSchema as id } from "../envelope/envelope-effect-schema.js";

import {
  MAX_PORT_LEASE_PAGE_SIZE,
  portLeaseEffectSchema,
  portLeasePortEffectSchema,
  portLeaseRevisionEffectSchema,
} from "./effect-schema.js";

export const PORT_LEASE_AGGREGATE_TYPE = "port_lease";

const mutation = {
  commandId: id,
  delivery: Schema.Literals(["duplicate", "new"]),
  lease: portLeaseEffectSchema,
  receipt: commandReceiptEffectSchema,
};
const acquisition = Schema.Struct({
  ...mutation,
  method: Schema.Literal("port.lease.acquire"),
});
const renewal = Schema.Struct({
  ...mutation,
  expectedRevision: portLeaseRevisionEffectSchema,
  method: Schema.Literal("port.lease.renew"),
});
const release = Schema.Struct({
  ...mutation,
  method: Schema.Literal("port.lease.release"),
});

const receiptMatches = (
  value: typeof acquisition.Type | typeof release.Type | typeof renewal.Type,
): boolean =>
  value.receipt.commandId === value.commandId &&
  value.receipt.method === value.method &&
  value.receipt.target.type === PORT_LEASE_AGGREGATE_TYPE &&
  value.receipt.target.id === value.lease.leaseId &&
  value.receipt.aggregateRevision === value.lease.revision;

export const portLeaseAcquireResultEffectSchema = acquisition.check(
  Schema.makeFilter(
    (value) =>
      receiptMatches(value) &&
      value.lease.revision === "1" &&
      value.lease.state === "active",
    { expected: "a new active lease bound to its receipt" },
  ),
);
export const portLeaseRenewResultEffectSchema = renewal.check(
  Schema.makeFilter(
    (value) =>
      receiptMatches(value) &&
      value.lease.state === "active" &&
      BigInt(value.lease.revision) === BigInt(value.expectedRevision) + 1n,
    { expected: "an active lease advanced by one revision" },
  ),
);
export const portLeaseReleaseResultEffectSchema = release.check(
  Schema.makeFilter(
    (value) => receiptMatches(value) && value.lease.state !== "active",
    { expected: "an ended lease bound to its receipt" },
  ),
);

/** A bind probe's answer at read time; leases are advisory, so a port may be in use or idle. */
export const portLeaseProbeEffectSchema = Schema.Struct({
  inUse: Schema.Boolean,
  port: portLeasePortEffectSchema,
});
export const portLeaseListItemEffectSchema = Schema.Struct({
  lease: portLeaseEffectSchema,
  probes: Schema.Array(portLeaseProbeEffectSchema),
}).check(
  Schema.makeFilter(
    (value) =>
      value.lease.state === "active" &&
      value.probes.map((probe) => probe.port).join(",") ===
        value.lease.ports.join(","),
    { expected: "one probe per port of an active lease" },
  ),
);
export const portLeaseRangeEffectSchema = Schema.Struct({
  end: portLeasePortEffectSchema,
  start: portLeasePortEffectSchema,
}).check(
  Schema.makeFilter((value) => value.start <= value.end, {
    expected: "an ascending port range",
  }),
);
export const portLeaseListResultEffectSchema = Schema.Struct({
  items: Schema.Array(portLeaseListItemEffectSchema).check(
    Schema.isMaxLength(MAX_PORT_LEASE_PAGE_SIZE),
  ),
  method: Schema.Literal("port.lease.list"),
  nextCursor: Schema.optional(id),
  range: portLeaseRangeEffectSchema,
}).check(
  Schema.makeFilter(
    (value) =>
      new Set(value.items.map((item) => item.lease.leaseId)).size ===
        value.items.length &&
      (value.nextCursor === undefined || value.items.length > 0),
    { expected: "unique leases and a cursor only after items" },
  ),
);

export const portLeaseResultEffectSchema = Schema.Union([
  portLeaseAcquireResultEffectSchema,
  portLeaseListResultEffectSchema,
  portLeaseReleaseResultEffectSchema,
  portLeaseRenewResultEffectSchema,
]);
