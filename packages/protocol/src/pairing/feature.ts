import {
  defineMaiaFeature,
  type MaiaFeatureOperationDescriptor,
  type MaiaOperationsFeature,
} from "../feature/descriptor/index.js";

/**
 * Pairing and scoped Node credentials (N3): a person shows the pairings,
 * previews a change and confirms it; a client redeems its one-time code, which
 * the Node accepts for this operation alone. A confirmation creates a code for
 * one role or revokes one pairing by its exact ID. The CLI alone exposes them:
 * no coordinator, voice, Desktop or mobile surface widens who may reach the
 * Node. The Node serves the person's three operations on loopback and over SSH,
 * never on its private-network listener. A redemption consumes a grant that a
 * person already confirmed and yields a credential that stays revocable, so it
 * is reversible and needs no confirmation of its own.
 *
 * The code and the credential each appear once, in the result that created
 * them, and never in a receipt: a replay returns the receipt without them.
 */
export const PAIRING_FEATURE_OPERATIONS = [
  {
    method: "node.pairing.show",
    nodeHandler: "pairing",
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
        reason: "Pairings and their roles are a person's to read.",
      },
      cli: true,
      coordinator: false,
      desktop: "reviewed-renderer-local-node",
      loopbackOnly: true,
      mobile: false,
      paired: true,
      voice: false,
    },
    sdk: { client: "local-node", operation: "showPairings" },
  },
  {
    method: "node.pairing.preview",
    nodeHandler: "pairing",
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
        reason: "A person reviews a pairing change before confirming it.",
      },
      cli: true,
      coordinator: false,
      desktop: false,
      loopbackOnly: true,
      mobile: false,
      paired: false,
      voice: false,
    },
    sdk: { client: "local-node", operation: "previewPairing" },
  },
  {
    method: "node.pairing.confirm",
    nodeHandler: "pairing",
    policy: {
      confirmation: "trusted-client-required",
      effectClass: "native-idempotent",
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
        reason: "Only a person creates or revokes a pairing.",
      },
      cli: true,
      coordinator: false,
      desktop: false,
      loopbackOnly: true,
      mobile: false,
      paired: false,
      voice: false,
    },
    sdk: { client: "local-node", operation: "confirmPairing" },
  },
  {
    method: "node.pairing.redeem",
    nodeHandler: "pairing",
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
        access: "human-only",
        reason:
          "A client redeems its own one-time code; an Agent never holds one.",
      },
      cli: true,
      coordinator: false,
      desktop: false,
      mobile: false,
      paired: false,
      voice: false,
    },
    sdk: { client: "local-node", operation: "redeemPairing" },
  },
] as const satisfies readonly MaiaFeatureOperationDescriptor[];

export const PAIRING_FEATURE: MaiaOperationsFeature<
  "pairing",
  typeof PAIRING_FEATURE_OPERATIONS
> = defineMaiaFeature({
  contributions: { routines: [], rules: [], schedules: [], skills: [] },
  id: "pairing",
  operations: PAIRING_FEATURE_OPERATIONS,
  schemaVersion: "maia.feature/pairing/v1",
});
