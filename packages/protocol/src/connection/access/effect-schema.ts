import * as Schema from "effect/Schema";

import { commandReceiptEffectSchema } from "../../command-receipt/effect-schema.js";
import {
  aggregateRevisionEffectSchema,
  protocolIdentifierEffectSchema as id,
  recordedAtEffectSchema,
} from "../../envelope/effect-schema.js";
import {
  CONNECTION_SCHEMA_VERSION,
  MAX_CONNECTION_PAGE_SIZE,
} from "../request/effect-schema.js";

/** The bound on the members of one pool; a pool names exact accounts. */
export const MAX_CONNECTION_POOL_MEMBERS = 32;

const proof = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{43}$/u));
const digest = Schema.String.check(Schema.isPattern(/^sha256:[a-f0-9]{64}$/u));
const revision = aggregateRevisionEffectSchema.check(
  Schema.isPattern(/^[1-9]\d*$/u),
);

/**
 * The exact scope a grant or pool belongs to: an organizational Workspace or a
 * Project. A Workspace's identifier is today's `container_` identifier
 * (R1b keeps identifiers); no `all` scope exists.
 */
export const connectionScopeEffectSchema = Schema.Struct({
  id,
  kind: Schema.Literals(["project", "workspace"]),
});
const grantState = Schema.Literals(["active", "revoked"]);
/** `off` clears a pool; `single` pins its one member; `rotate` spreads Sessions over its members. */
const poolMode = Schema.Literals(["off", "rotate", "single"]);

const members = Schema.Array(id).check(
  Schema.isMaxLength(MAX_CONNECTION_POOL_MEMBERS),
  Schema.makeFilter((values) => new Set(values).size === values.length, {
    expected: "unique pool members",
  }),
);
const modeFitsMembers = (value: {
  readonly members: readonly string[];
  readonly mode: typeof poolMode.Type;
}): boolean => {
  if (value.mode === "off") return value.members.length === 0;
  return value.mode === "single"
    ? value.members.length === 1
    : value.members.length > 0;
};
const inOrder = (value: { createdAt: string; updatedAt: string }): boolean =>
  Date.parse(value.createdAt) <= Date.parse(value.updatedAt);

/** One Connection granted to one scope; each change advances the revision by one. */
export const connectionGrantEffectSchema = Schema.Struct({
  connectionId: id,
  createdAt: recordedAtEffectSchema,
  grantId: id.check(Schema.isPattern(/^grant_[a-f0-9]{32}$/u)),
  revision,
  schemaVersion: Schema.Literal(CONNECTION_SCHEMA_VERSION),
  scope: connectionScopeEffectSchema,
  state: grantState,
  updatedAt: recordedAtEffectSchema,
}).check(
  Schema.makeFilter(inOrder),
  // Grant, revoke and grant again alternate, so an odd revision is active.
  Schema.makeFilter(
    (value) =>
      (value.state === "active") === (BigInt(value.revision) % 2n === 1n),
    { expected: "an active grant at an odd revision" },
  ),
);

/** The one pool of a scope; its members are Connections granted to that scope. */
export const connectionPoolEffectSchema = Schema.Struct({
  createdAt: recordedAtEffectSchema,
  members,
  mode: poolMode,
  poolId: id.check(Schema.isPattern(/^pool_[a-f0-9]{32}$/u)),
  revision,
  schemaVersion: Schema.Literal(CONNECTION_SCHEMA_VERSION),
  scope: connectionScopeEffectSchema,
  updatedAt: recordedAtEffectSchema,
}).check(
  Schema.makeFilter(inOrder),
  Schema.makeFilter(modeFitsMembers, { expected: "members that fit the mode" }),
);

const listing = {
  afterCursor: Schema.optional(id),
  limit: Schema.Int.check(
    Schema.isBetween({ maximum: MAX_CONNECTION_PAGE_SIZE, minimum: 1 }),
  ),
  scope: Schema.optional(connectionScopeEffectSchema),
};
export const connectionGrantListParametersEffectSchema = Schema.Struct({
  ...listing,
  connectionId: Schema.optional(id),
  state: Schema.optional(grantState),
});
export const connectionPoolListParametersEffectSchema = Schema.Struct(listing);

const unique = (values: readonly string[]): boolean =>
  new Set(values).size === values.length;
export const connectionGrantListResultEffectSchema = Schema.Struct({
  items: Schema.Array(connectionGrantEffectSchema).check(
    Schema.isMaxLength(MAX_CONNECTION_PAGE_SIZE),
  ),
  method: Schema.Literal("connection.grant.list"),
  nextCursor: Schema.optional(id),
}).check(
  Schema.makeFilter(
    (value) =>
      unique(value.items.map((item) => item.grantId)) &&
      (value.nextCursor === undefined || value.items.length > 0),
  ),
);
export const connectionPoolListResultEffectSchema = Schema.Struct({
  items: Schema.Array(connectionPoolEffectSchema).check(
    Schema.isMaxLength(MAX_CONNECTION_PAGE_SIZE),
  ),
  method: Schema.Literal("connection.pool.list"),
  nextCursor: Schema.optional(id),
}).check(
  Schema.makeFilter(
    (value) =>
      unique(value.items.map((item) => item.poolId)) &&
      (value.nextCursor === undefined || value.items.length > 0),
  ),
);

const confirmation = { inputDigest: digest, proof };
/** What a preview shows: who issued it, for how long, and the revision it read. */
const issued = {
  actorId: id,
  expectedRevision: aggregateRevisionEffectSchema,
  expiresAt: recordedAtEffectSchema,
  issuedAt: recordedAtEffectSchema,
  ...confirmation,
};
const forward = (value: {
  readonly expiresAt: string;
  readonly issuedAt: string;
}): boolean => Date.parse(value.issuedAt) < Date.parse(value.expiresAt);

const grantInput = {
  commandId: id,
  connectionId: id,
  granted: Schema.Boolean,
  scope: connectionScopeEffectSchema,
};
const poolInput = {
  commandId: id,
  members,
  mode: poolMode,
  scope: connectionScopeEffectSchema,
};
const confirmed = {
  actorId: id,
  commandId: id,
  delivery: Schema.Literals(["duplicate", "new"]),
  expectedRevision: aggregateRevisionEffectSchema,
  inputDigest: digest,
  receipt: commandReceiptEffectSchema,
};

export const connectionGrantSetPreviewParametersEffectSchema =
  Schema.Struct(grantInput);
export const connectionGrantSetConfirmParametersEffectSchema = Schema.Struct({
  ...grantInput,
  expectedRevision: aggregateRevisionEffectSchema,
  ...confirmation,
});
export const connectionPoolSetPreviewParametersEffectSchema = Schema.Struct(
  poolInput,
).check(Schema.makeFilter(modeFitsMembers));
export const connectionPoolSetConfirmParametersEffectSchema = Schema.Struct({
  ...poolInput,
  expectedRevision: aggregateRevisionEffectSchema,
  ...confirmation,
}).check(Schema.makeFilter(modeFitsMembers));

/** The preview carries the record it read, so the confirmation shows a diff. */
export const connectionGrantSetPreviewResultEffectSchema = Schema.Struct({
  ...grantInput,
  ...issued,
  current: Schema.optional(connectionGrantEffectSchema),
  method: Schema.Literal("connection.grant.set.preview"),
}).check(Schema.makeFilter(forward));
export const connectionPoolSetPreviewResultEffectSchema = Schema.Struct({
  ...poolInput,
  ...issued,
  current: Schema.optional(connectionPoolEffectSchema),
  method: Schema.Literal("connection.pool.set.preview"),
}).check(Schema.makeFilter(forward), Schema.makeFilter(modeFitsMembers));

const receiptMatches = (value: {
  readonly actorId: string;
  readonly commandId: string;
  readonly expectedRevision: string;
  readonly method: string;
  readonly receipt: typeof commandReceiptEffectSchema.Type;
  readonly record: {
    readonly revision: string;
    readonly updatedAt: string;
  };
  readonly target: { readonly id: string; readonly type: string };
}): boolean =>
  value.receipt.actorId === value.actorId &&
  value.receipt.commandId === value.commandId &&
  value.receipt.method === value.method &&
  value.receipt.target.type === value.target.type &&
  value.receipt.target.id === value.target.id &&
  value.receipt.aggregateRevision === value.record.revision &&
  value.receipt.createdAt === value.record.updatedAt &&
  BigInt(value.record.revision) === BigInt(value.expectedRevision) + 1n;

export const connectionGrantSetConfirmResultEffectSchema = Schema.Struct({
  ...confirmed,
  grant: connectionGrantEffectSchema,
  method: Schema.Literal("connection.grant.set.confirm"),
}).check(
  Schema.makeFilter((value) =>
    receiptMatches({
      ...value,
      record: value.grant,
      target: { id: value.grant.grantId, type: "connection_grant" },
    }),
  ),
);
export const connectionPoolSetConfirmResultEffectSchema = Schema.Struct({
  ...confirmed,
  method: Schema.Literal("connection.pool.set.confirm"),
  pool: connectionPoolEffectSchema,
}).check(
  Schema.makeFilter((value) =>
    receiptMatches({
      ...value,
      record: value.pool,
      target: { id: value.pool.poolId, type: "connection_pool" },
    }),
  ),
);

export const connectionAccessRequestEffectSchema = Schema.Union([
  Schema.Struct({
    method: Schema.Literal("connection.grant.list"),
    parameters: connectionGrantListParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("connection.grant.set.preview"),
    parameters: connectionGrantSetPreviewParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("connection.grant.set.confirm"),
    parameters: connectionGrantSetConfirmParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("connection.pool.list"),
    parameters: connectionPoolListParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("connection.pool.set.preview"),
    parameters: connectionPoolSetPreviewParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("connection.pool.set.confirm"),
    parameters: connectionPoolSetConfirmParametersEffectSchema,
  }),
]);
export const connectionAccessResultEffectSchema = Schema.Union([
  connectionGrantListResultEffectSchema,
  connectionGrantSetPreviewResultEffectSchema,
  connectionGrantSetConfirmResultEffectSchema,
  connectionPoolListResultEffectSchema,
  connectionPoolSetPreviewResultEffectSchema,
  connectionPoolSetConfirmResultEffectSchema,
]);
