import {
  defineMaiaFeature,
  type MaiaFeatureOperationDescriptor,
  type MaiaOperationsFeature,
} from "../feature/descriptor/index.js";

/**
 * The private-network reach of the Node (D-230): an operator shows it,
 * previews a change and confirms it. The CLI alone exposes it; no coordinator,
 * voice, Desktop or mobile surface can widen where the Node listens.
 *
 * A confirmation writes its receipt before the listener binds, so its result
 * carries the bind outcome in `applied` and `show` reports the live state; a
 * retry replays the receipt and reconciles again. A preview of a bind names its
 * `transport` (cleartext HTTP, D-238) so each projection can warn.
 */
export const REACH_FEATURE_OPERATIONS = [
  {
    method: "node.reach.show",
    nodeHandler: "reach",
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
        access: "human-only",
        reason: "The Node's network reach is a person's to read.",
      },
      cli: true,
      coordinator: false,
      desktop: "reviewed-renderer-local-node",
      mobile: false,
      paired: true,
      voice: false,
    },
    sdk: { client: "local-node", operation: "showReach" },
  },
  {
    method: "node.reach.preview",
    nodeHandler: "reach",
    policy: {
      confirmation: "none",
      effectClass: "none",
      idempotency: "command-id",
      ownReceipt: false,
      receipt: "none",
      releaseQualified: false,
      revisionGuard: true,
      risk: "reversible",
    },
    primitives: ["preview"],
    projections: {
      agent: {
        access: "human-only",
        reason: "A person reviews this node reach change before confirming it.",
      },
      cli: true,
      coordinator: false,
      desktop: false,
      loopbackOnly: true,
      mobile: false,
      paired: false,
      voice: false,
    },
    sdk: { client: "local-node", operation: "previewReach" },
  },
  {
    method: "node.reach.confirm",
    nodeHandler: "reach",
    policy: {
      confirmation: "trusted-client-required",
      effectClass: "external-uncertain",
      idempotency: "command-id",
      ownReceipt: true,
      receipt: "required",
      releaseQualified: false,
      revisionGuard: true,
      risk: "consequential",
    },
    primitives: ["confirmation", "receipt"],
    projections: {
      agent: {
        access: "human-only",
        reason: "Only a person confirms node reach changes.",
      },
      cli: true,
      coordinator: false,
      desktop: false,
      loopbackOnly: true,
      mobile: false,
      paired: false,
      voice: false,
    },
    sdk: { client: "local-node", operation: "confirmReach" },
  },
] as const satisfies readonly MaiaFeatureOperationDescriptor[];

export const REACH_FEATURE: MaiaOperationsFeature<
  "reach",
  typeof REACH_FEATURE_OPERATIONS
> = defineMaiaFeature({
  contributions: { routines: [], rules: [], schedules: [], skills: [] },
  id: "reach",
  operations: REACH_FEATURE_OPERATIONS,
  schemaVersion: "maia.feature/reach/v1",
});
