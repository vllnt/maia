import * as Schema from "effect/Schema";

import { commandReceiptEffectSchema } from "../command-receipt/effect-schema.js";
import {
  aggregateRevisionEffectSchema,
  displayNameEffectSchema,
  protocolIdentifierEffectSchema,
  recordedAtEffectSchema,
} from "../envelope/effect-schema.js";

import { containerIdentifierEffectSchema as id } from "./identity-effect-schema.js";
const revision = aggregateRevisionEffectSchema.check(
  Schema.isPattern(/^[1-9]\d*$/u),
);
const cursor = protocolIdentifierEffectSchema;
const limit = Schema.Int.check(Schema.isBetween({ maximum: 100, minimum: 1 }));
const proof = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{43}$/u));
const digest = Schema.String.check(Schema.isPattern(/^sha256:[a-f0-9]{64}$/u));

export const containerEffectSchema = Schema.Struct({
  createdAt: recordedAtEffectSchema,
  id,
  name: displayNameEffectSchema,
  revision,
  schemaVersion: Schema.Literal("maia.container/v1"),
  updatedAt: recordedAtEffectSchema,
}).check(
  Schema.makeFilter(
    (value) => Date.parse(value.createdAt) <= Date.parse(value.updatedAt),
  ),
);
export const containerProjectSummaryEffectSchema = Schema.Struct({
  id: protocolIdentifierEffectSchema,
  name: displayNameEffectSchema,
  revision,
});
export const containerListParametersEffectSchema = Schema.Struct({
  afterCursor: Schema.optional(cursor),
  limit,
});
export const containerShowParametersEffectSchema = Schema.Struct({
  afterCursor: Schema.optional(cursor),
  containerId: id,
  limit,
});
export const containerListResultEffectSchema = Schema.Struct({
  items: Schema.Array(containerEffectSchema).check(Schema.isMaxLength(100)),
  method: Schema.Literal("container.list"),
  nextCursor: Schema.optional(cursor),
}).check(
  Schema.makeFilter(
    (value) =>
      new Set(value.items.map((item) => item.id)).size === value.items.length,
  ),
);
export const containerShowResultEffectSchema = Schema.Struct({
  container: containerEffectSchema,
  method: Schema.Literal("container.show"),
  nextCursor: Schema.optional(cursor),
  projects: Schema.Array(containerProjectSummaryEffectSchema).check(
    Schema.isMaxLength(100),
  ),
}).check(
  Schema.makeFilter(
    (value) =>
      new Set(value.projects.map((item) => item.id)).size ===
      value.projects.length,
  ),
);
/** The row bound of one Workspace → Project index page. */
const MAX_INDEX_PAGE_ROWS = 500;
const indexLimit = Schema.Int.check(
  Schema.isBetween({ maximum: MAX_INDEX_PAGE_ROWS, minimum: 1 }),
);
const containerIndexProjectEffectSchema = Schema.Struct({
  ...containerProjectSummaryEffectSchema.fields,
  path: Schema.optional(Schema.String.check(Schema.isBetweenLength(1, 4096))),
});
const containerIndexEntryEffectSchema = Schema.Struct({
  container: containerEffectSchema,
  projectCount: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  projects: Schema.Array(containerIndexProjectEffectSchema),
}).check(
  Schema.makeFilter(
    (value) =>
      value.projects.length <= value.projectCount &&
      new Set(value.projects.map((item) => item.id)).size ===
        value.projects.length,
  ),
);
export const containerIndexListParametersEffectSchema = Schema.Struct({
  afterCursor: Schema.optional(cursor),
  limit: indexLimit,
});
/**
 * The rows an index page spends: one per Project, or one for a Workspace that
 * groups none. The protocol owns this count; the SDK holds a page to its limit
 * with it.
 */
export const containerIndexRows = (
  items: readonly { readonly projects: readonly unknown[] }[],
): number =>
  items.reduce((rows, item) => rows + Math.max(item.projects.length, 1), 0);
export const containerIndexListResultEffectSchema = Schema.Struct({
  items: Schema.Array(containerIndexEntryEffectSchema),
  method: Schema.Literal("container.index.list"),
  nextCursor: Schema.optional(cursor),
}).check(
  Schema.makeFilter(
    (value) =>
      containerIndexRows(value.items) <= MAX_INDEX_PAGE_ROWS &&
      new Set(value.items.map((item) => item.container.id)).size ===
        value.items.length,
  ),
);
const create = {
  commandId: protocolIdentifierEffectSchema,
  name: displayNameEffectSchema,
};
const rename = {
  ...create,
  containerId: id,
  expectedRevision: revision,
};
const confirmation = { inputDigest: digest, proof };
const issued = {
  ...confirmation,
  actorId: protocolIdentifierEffectSchema,
  expiresAt: recordedAtEffectSchema,
  issuedAt: recordedAtEffectSchema,
};
const forward = (value: {
  readonly expiresAt: string;
  readonly issuedAt: string;
}) => Date.parse(value.issuedAt) < Date.parse(value.expiresAt);
export const containerCreatePreviewParametersEffectSchema =
  Schema.Struct(create);
export const containerRenamePreviewParametersEffectSchema =
  Schema.Struct(rename);
export const containerCreateConfirmParametersEffectSchema = Schema.Struct({
  ...create,
  ...confirmation,
});
export const containerRenameConfirmParametersEffectSchema = Schema.Struct({
  ...rename,
  ...confirmation,
});
export const containerCreatePreviewResultEffectSchema = Schema.Struct({
  ...create,
  ...issued,
  containerId: id,
  method: Schema.Literal("container.create.preview"),
}).check(Schema.makeFilter(forward));
export const containerRenamePreviewResultEffectSchema = Schema.Struct({
  ...rename,
  ...issued,
  method: Schema.Literal("container.rename.preview"),
}).check(Schema.makeFilter(forward));
const confirmed = {
  actorId: protocolIdentifierEffectSchema,
  commandId: protocolIdentifierEffectSchema,
  container: containerEffectSchema,
  delivery: Schema.Literals(["new", "duplicate"]),
  inputDigest: digest,
  receipt: commandReceiptEffectSchema,
};
const receiptMatches = (value: {
  readonly actorId: string;
  readonly commandId: string;
  readonly container: typeof containerEffectSchema.Type;
  readonly method: string;
  readonly receipt: typeof commandReceiptEffectSchema.Type;
}) =>
  value.receipt.actorId === value.actorId &&
  value.receipt.commandId === value.commandId &&
  value.receipt.method === value.method &&
  value.receipt.target.type === "container" &&
  value.receipt.target.id === value.container.id &&
  value.receipt.aggregateRevision === value.container.revision &&
  value.receipt.createdAt === value.container.updatedAt;
export const containerCreateConfirmResultEffectSchema = Schema.Struct({
  ...confirmed,
  method: Schema.Literal("container.create.confirm"),
}).check(
  Schema.makeFilter(
    (value) =>
      receiptMatches(value) &&
      value.container.revision === "1" &&
      value.container.createdAt === value.container.updatedAt,
  ),
);
export const containerRenameConfirmResultEffectSchema = Schema.Struct({
  ...confirmed,
  expectedRevision: revision,
  method: Schema.Literal("container.rename.confirm"),
}).check(
  Schema.makeFilter(
    (value) =>
      receiptMatches(value) &&
      BigInt(value.container.revision) === BigInt(value.expectedRevision) + 1n,
  ),
);
export const containerRequestEffectSchema = Schema.Union([
  Schema.Struct({
    method: Schema.Literal("container.list"),
    parameters: containerListParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("container.show"),
    parameters: containerShowParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("container.index.list"),
    parameters: containerIndexListParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("container.create.preview"),
    parameters: containerCreatePreviewParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("container.create.confirm"),
    parameters: containerCreateConfirmParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("container.rename.preview"),
    parameters: containerRenamePreviewParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("container.rename.confirm"),
    parameters: containerRenameConfirmParametersEffectSchema,
  }),
]);
export const containerResultEffectSchema = Schema.Union([
  containerListResultEffectSchema,
  containerShowResultEffectSchema,
  containerIndexListResultEffectSchema,
  containerCreatePreviewResultEffectSchema,
  containerCreateConfirmResultEffectSchema,
  containerRenamePreviewResultEffectSchema,
  containerRenameConfirmResultEffectSchema,
]);

export { containerIdentifierEffectSchema } from "./identity-effect-schema.js";
