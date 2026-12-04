import {
  defineMaiaFeature,
  type MaiaFeatureOperationDescriptor,
  type MaiaOperationsFeature,
} from "../feature/descriptor/index.js";

/** Advisory TCP port leases for Sessions and coordinators. */
export const PORT_LEASE_FEATURE_OPERATIONS = [
  {
    method: "port.lease.acquire",
    nodeHandler: "portLease",
    policy: {
      confirmation: "none",
      effectClass: "native-idempotent",
      idempotency: "command-id",
      ownReceipt: true,
      receipt: "required",
      releaseQualified: false,
      revisionGuard: false,
      risk: "reversible",
    },
    primitives: ["receipt"],
    projections: {
      agent: {
        access: "unsupported",
        reason: "Agent definitions may not request port lease changes yet.",
      },
      cli: true,
      coordinator: {
        description:
          "Lease 1-8 free TCP ports from this Node's range for a Session (sessionId) or for yourself. Leases are advisory and expire unless renewed; a bind probe proves each port free when granted. preferred is honored when it is inside the range and free. Choose a unique commandId and reuse it to retry.",
        destructive: false,
        readOnly: false,
        target: "sessionId",
      },
      desktop: false,
      mobile: false,
      paired: true,
      session: {
        group: "runtime",
      },
      voice: false,
    },
    sdk: { client: "local-node", operation: "acquirePortLease" },
  },
  {
    method: "port.lease.renew",
    nodeHandler: "portLease",
    policy: {
      confirmation: "none",
      effectClass: "native-idempotent",
      idempotency: "command-id",
      ownReceipt: true,
      receipt: "required",
      releaseQualified: false,
      revisionGuard: true,
      risk: "reversible",
    },
    primitives: ["receipt"],
    projections: {
      agent: {
        access: "unsupported",
        reason: "Agent definitions may not request port lease changes yet.",
      },
      cli: true,
      coordinator: {
        description:
          "Extend a port lease by its time to live at the lease's current revision.",
        destructive: false,
        readOnly: false,
      },
      desktop: false,
      mobile: false,
      paired: true,
      session: {
        group: "runtime",
      },
      voice: false,
    },
    sdk: { client: "local-node", operation: "renewPortLease" },
  },
  {
    method: "port.lease.release",
    nodeHandler: "portLease",
    policy: {
      confirmation: "none",
      effectClass: "native-idempotent",
      idempotency: "command-id",
      ownReceipt: true,
      receipt: "required",
      releaseQualified: false,
      revisionGuard: false,
      risk: "reversible",
    },
    primitives: ["receipt"],
    projections: {
      agent: {
        access: "unsupported",
        reason: "Agent definitions may not request port lease changes yet.",
      },
      cli: true,
      coordinator: {
        description:
          "Release a port lease; releasing a lease that already ended succeeds and frees nothing more.",
        destructive: false,
        readOnly: false,
      },
      desktop: false,
      mobile: false,
      paired: true,
      session: {
        group: "runtime",
      },
      voice: false,
    },
    sdk: { client: "local-node", operation: "releasePortLease" },
  },
  {
    method: "port.lease.list",
    nodeHandler: "portLease",
    policy: {
      confirmation: "none",
      effectClass: "none",
      idempotency: "none",
      ownReceipt: false,
      receipt: "none",
      releaseQualified: false,
      revisionGuard: false,
      risk: "read",
    },
    primitives: ["read"],
    projections: {
      agent: {
        access: "unsupported",
        reason: "Agent definitions may not request port lease reads yet.",
      },
      cli: true,
      coordinator: {
        description:
          "List active port leases, optionally for one Session, with whether a process listens on each port now and the Node's range. Next page: afterCursor set to the result nextCursor.",
        destructive: false,
        readOnly: true,
      },
      desktop: false,
      mobile: false,
      paired: true,
      session: {
        group: "runtime",
      },
      voice: false,
    },
    sdk: { client: "local-node", operation: "listPortLeases" },
  },
] as const satisfies readonly MaiaFeatureOperationDescriptor[];

export const PORT_LEASE_FEATURE: MaiaOperationsFeature<
  "port-lease",
  typeof PORT_LEASE_FEATURE_OPERATIONS
> = defineMaiaFeature({
  contributions: { routines: [], rules: [], schedules: [], skills: [] },
  id: "port-lease",
  operations: PORT_LEASE_FEATURE_OPERATIONS,
  schemaVersion: "maia.feature/port-lease/v1",
});
