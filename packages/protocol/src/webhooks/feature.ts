import {
  defineMaiaFeature,
  type MaiaFeatureOperationDescriptor,
  type MaiaOperationsFeature,
} from "../feature/descriptor/index.js";

/** Outbound webhooks send signed hook events without text; an operator changes them in two phases. */
export const WEBHOOKS_FEATURE_OPERATIONS = [
  {
    method: "webhooks.list",
    nodeHandler: "webhooks",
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
      cli: true,
      coordinator: false,
      desktop: false,
      mobile: false,
      voice: false,
    },
    sdk: { client: "local-node", operation: "listWebhooks" },
  },
  {
    method: "webhooks.deliveries",
    nodeHandler: "webhooks",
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
      cli: true,
      coordinator: false,
      desktop: false,
      mobile: false,
      voice: false,
    },
    sdk: { client: "local-node", operation: "listWebhookDeliveries" },
  },
  {
    method: "webhooks.change.preview",
    nodeHandler: "webhooks",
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
      cli: true,
      coordinator: false,
      desktop: false,
      mobile: false,
      voice: false,
    },
    sdk: { client: "local-node", operation: "previewWebhookChange" },
  },
  {
    method: "webhooks.change.confirm",
    nodeHandler: "webhooks",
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
      cli: true,
      coordinator: false,
      desktop: false,
      mobile: false,
      voice: false,
    },
    sdk: { client: "local-node", operation: "confirmWebhookChange" },
  },
] as const satisfies readonly MaiaFeatureOperationDescriptor[];

export const WEBHOOKS_FEATURE: MaiaOperationsFeature<
  "webhooks",
  typeof WEBHOOKS_FEATURE_OPERATIONS
> = defineMaiaFeature({
  contributions: { routines: [], rules: [], schedules: [], skills: [] },
  id: "webhooks",
  operations: WEBHOOKS_FEATURE_OPERATIONS,
  schemaVersion: "maia.feature/webhooks/v1",
});
