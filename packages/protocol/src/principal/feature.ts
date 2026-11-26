import {
  defineMaiaFeature,
  type MaiaFeatureOperationDescriptor,
  type MaiaOperationsFeature,
} from "../feature/descriptor/index.js";

/**
 * Bot principals (B3): a person shows the bots, previews a change and confirms
 * it. A confirmation creates a bot with a name and one role, whose token it
 * returns once, or revokes one bot by its exact ID. A bot reaches the Node's
 * MCP endpoint with that token alone: its role decides which tools it lists,
 * and a tool that would change something answers with a confirmation request
 * for a person instead of running. The CLI alone exposes these operations: no
 * coordinator, bot, voice, Desktop or mobile surface widens who may reach the
 * Node. The Node serves them on loopback and over SSH, never on its
 * private-network listener.
 *
 * The token appears once, in the result that created it, and never in a
 * receipt: a replay returns the receipt without it.
 */
export const PRINCIPAL_FEATURE_OPERATIONS = [
  {
    method: "node.principal.show",
    nodeHandler: "principal",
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
        reason: "Principals and their roles are a person's to read.",
      },
      cli: true,
      coordinator: false,
      desktop: false,
      loopbackOnly: true,
      mobile: false,
      paired: false,
      voice: false,
    },
    sdk: { client: "local-node", operation: "showPrincipals" },
  },
  {
    method: "node.principal.preview",
    nodeHandler: "principal",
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
        reason: "A person reviews a principal change before confirming it.",
      },
      cli: true,
      coordinator: false,
      desktop: false,
      loopbackOnly: true,
      mobile: false,
      paired: false,
      voice: false,
    },
    sdk: { client: "local-node", operation: "previewPrincipal" },
  },
  {
    method: "node.principal.confirm",
    nodeHandler: "principal",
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
        reason: "Only a person creates or revokes a bot.",
      },
      cli: true,
      coordinator: false,
      desktop: false,
      loopbackOnly: true,
      mobile: false,
      paired: false,
      voice: false,
    },
    sdk: { client: "local-node", operation: "confirmPrincipal" },
  },
] as const satisfies readonly MaiaFeatureOperationDescriptor[];

export const PRINCIPAL_FEATURE: MaiaOperationsFeature<
  "principal",
  typeof PRINCIPAL_FEATURE_OPERATIONS
> = defineMaiaFeature({
  contributions: { routines: [], rules: [], schedules: [], skills: [] },
  id: "principal",
  operations: PRINCIPAL_FEATURE_OPERATIONS,
  schemaVersion: "maia.feature/principal/v1",
});
