const AT = "2026-11-23T08:00:00.000Z";

export const HOOK_ID = `hook_${"a".repeat(32)}`;
export const DIGEST = `sha256:${"c".repeat(64)}`;
export const PROOF = "q".repeat(43);

/** The spec of a webhook that posts one event to a public address. */
export const SPEC = {
  allowPrivate: false,
  events: ["session.idle"],
  filters: [],
  secretEnv: "MAIA_WEBHOOK_SECRET_HOOK",
  url: "https://receiver.example/hook",
} as const;

/** A webhook as `webhooks.list` answers it, at `revision` and `state`. */
export const hookOf = (
  fields: {
    readonly id?: string;
    readonly revision?: string;
    readonly state?: "active" | "removed";
  } = {},
) => ({
  actorId: "actor_local_user",
  createdAt: AT,
  droppedParked: 0,
  gapResets: 0,
  id: fields.id ?? HOOK_ID,
  revision: fields.revision ?? "1",
  schemaVersion: "maia.webhook/v1",
  spec: SPEC,
  state: fields.state ?? "active",
  updatedAt: AT,
});

/** The Node's preview of `change` under `commandId`, naming `current` for a change to a webhook it holds. */
export const previewOf = (
  change: object,
  commandId: string,
  extra: object = {},
) => ({
  actorId: "actor_local_user",
  change,
  commandId,
  expiresAt: "2026-11-23T08:00:30.000Z",
  inputDigest: DIGEST,
  issuedAt: AT,
  method: "webhooks.change.preview",
  proof: PROOF,
  webhookId: HOOK_ID,
  ...extra,
});

/** The Node's receipt for a confirmed `kind` change under `commandId`, leaving the webhook at `revision`. */
export const confirmedOf = (
  kind: "add" | "remove",
  commandId: string,
  revision: string,
) => ({
  actorId: "actor_local_user",
  commandId,
  delivery: "new",
  inputDigest: DIGEST,
  kind,
  method: "webhooks.change.confirm",
  receipt: {
    actorId: "actor_local_user",
    aggregateRevision: revision,
    commandId,
    createdAt: AT,
    eventCursor: "3",
    method: "webhooks.change.confirm",
    receiptId: "receipt_01",
    schemaVersion: 1,
    state: "succeeded",
    target: { id: HOOK_ID, type: "webhook" },
    updatedAt: AT,
  },
  webhook: hookOf({ revision, state: kind === "add" ? "active" : "removed" }),
});
