import {
  defineMaiaFeature,
  type MaiaFeatureOperationDescriptor,
  type MaiaOperationsFeature,
} from "../feature/descriptor/index.js";

/**
 * Secret requests by name (SEC): a Session asks for a secret by its name,
 * the person finds one card in their inbox, and the person sets the value in
 * that Node's secret store with a previewed, confirmed command. No value
 * crosses an agent, an inbox answer, an event, a hook, a receipt or a
 * transcript.
 */
export const SECRET_FEATURE_OPERATIONS = [
  {
    method: "secret.request",
    nodeHandler: "secret",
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
    primitives: ["message", "receipt"],
    projections: {
      agent: {
        access: "unsupported",
        reason:
          "Agent definitions may not request secrets yet; a Session asks through its own credential.",
      },
      cli: false,
      coordinator: false,
      desktop: false,
      mobile: false,
      paired: false,
      session: {
        description:
          "Ask your user for a secret by name only: name (a letter first, then letters, digits, _ . -, up to 64) and a unique commandId reused only to retry. Your user finds one inbox card and sets the value in this Node's secret store; never put a value in a message, answer or tool call. 16 open requests a Session.",
        group: "secrets",
      },
      voice: false,
    },
    sdk: { client: "local-node", operation: "requestSecret" },
  },
  {
    method: "secret.set.preview",
    nodeHandler: "secret",
    policy: {
      confirmation: "none",
      effectClass: "none",
      idempotency: "none",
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
        reason: "A person reviews the secret they set before confirming it.",
      },
      cli: true,
      coordinator: false,
      desktop: false,
      loopbackOnly: true,
      mobile: false,
      paired: false,
      voice: false,
    },
    sdk: { client: "local-node", operation: "previewSecretSet" },
  },
  {
    method: "secret.set.confirm",
    nodeHandler: "secret",
    policy: {
      confirmation: "trusted-client-required",
      effectClass: "native-reconcilable",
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
        reason: "Only a person sets a secret value.",
      },
      cli: true,
      coordinator: false,
      desktop: false,
      loopbackOnly: true,
      mobile: false,
      paired: false,
      voice: false,
    },
    sdk: { client: "local-node", operation: "confirmSecretSet" },
  },
] as const satisfies readonly MaiaFeatureOperationDescriptor[];

export const SECRET_FEATURE: MaiaOperationsFeature<
  "secret",
  typeof SECRET_FEATURE_OPERATIONS
> = defineMaiaFeature({
  contributions: { routines: [], rules: [], schedules: [], skills: [] },
  id: "secret",
  operations: SECRET_FEATURE_OPERATIONS,
  schemaVersion: "maia.feature/secret/v1",
});
