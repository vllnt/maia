import {
  defineMaiaFeature,
  type MaiaFeatureOperationDescriptor,
  type MaiaOperationsFeature,
} from "../feature/descriptor/index.js";

/**
 * A person's inbox on one Node (IN1): what waits for that person (a harness
 * approval, a question, a confirmation, a failed turn, a finished Session),
 * read, answered, settled or snoozed. Each item belongs to one principal and
 * no other principal reads or changes it. An answer is `approval.respond`
 * through the item: the person reads the request with `inbox.show`, and the
 * answer binds the digest read, a command ID and one receipt. The CLI and a
 * paired browser read, settle and snooze; a coordinator never answers for a
 * person. A Session posts a text its person must read with `inbox.post`
 * (MUSTREAD-1); the person reads it with `inbox.show` and settles it once read.
 * The Desktop renderer reads, settles and snoozes as a paired browser does.
 */
export const INBOX_FEATURE_OPERATIONS = [
  {
    method: "inbox.list",
    nodeHandler: "inbox",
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
        reason:
          "Agent definitions may not request inbox reads: an item belongs to one person.",
      },
      cli: true,
      coordinator: false,
      desktop: "reviewed-renderer-local-node",
      mobile: false,
      paired: true,
      voice: false,
    },
    sdk: { client: "local-node", operation: "listInbox" },
  },
  {
    method: "inbox.post",
    nodeHandler: "inbox",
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
          "Agent definitions may not post to an inbox yet; a Session posts through its own credential.",
      },
      cli: false,
      coordinator: false,
      desktop: false,
      mobile: false,
      paired: false,
      session: {
        description:
          "Put a text your user must read in their inbox until they read it: a draft, a report, what a question refers to. title: one line, up to 120. markdown: up to 64 KiB, no control characters but line breaks and tabs. commandId: unique, reused only to retry. Never a secret. 16 unread a Session.",
        group: "inbox",
      },
      voice: false,
    },
    sdk: { client: "local-node", operation: "postInboxItem" },
  },
  {
    method: "inbox.show",
    nodeHandler: "inbox",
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
        reason:
          "Agent definitions may not request inbox reads: an item belongs to one person.",
      },
      cli: true,
      coordinator: false,
      desktop: "reviewed-renderer-local-node",
      mobile: false,
      paired: true,
      voice: false,
    },
    sdk: { client: "local-node", operation: "showInboxItem" },
  },
  {
    method: "inbox.respond",
    nodeHandler: "inbox",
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
        reason: "Only a person answers an item in their own inbox.",
      },
      cli: true,
      coordinator: false,
      desktop: "reviewed-renderer-local-node",
      mobile: false,
      paired: true,
      voice: false,
    },
    sdk: { client: "local-node", operation: "respondToInboxItem" },
  },
  {
    method: "inbox.settle",
    nodeHandler: "inbox",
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
        access: "human-only",
        reason: "Only a person settles an item in their own inbox.",
      },
      cli: true,
      coordinator: false,
      desktop: "reviewed-renderer-local-node",
      mobile: false,
      paired: true,
      voice: false,
    },
    sdk: { client: "local-node", operation: "settleInboxItem" },
  },
  {
    method: "inbox.snooze",
    nodeHandler: "inbox",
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
        access: "human-only",
        reason: "Only a person snoozes an item in their own inbox.",
      },
      cli: true,
      coordinator: false,
      desktop: "reviewed-renderer-local-node",
      mobile: false,
      paired: true,
      voice: false,
    },
    sdk: { client: "local-node", operation: "snoozeInboxItem" },
  },
] as const satisfies readonly MaiaFeatureOperationDescriptor[];

export const INBOX_FEATURE: MaiaOperationsFeature<
  "inbox",
  typeof INBOX_FEATURE_OPERATIONS
> = defineMaiaFeature({
  contributions: { routines: [], rules: [], schedules: [], skills: [] },
  id: "inbox",
  operations: INBOX_FEATURE_OPERATIONS,
  schemaVersion: "maia.feature/inbox/v1",
});
