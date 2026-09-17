import * as Schema from "effect/Schema";

import { aggregateRevisionEffectSchema } from "../aggregate/revision-effect-schema.js";
import { commandReceiptEffectSchema } from "../command-receipt/effect-schema.js";
import { protocolIdentifierEffectSchema } from "../envelope-effect-schema.js";
import { displayNameEffectSchema } from "../project-workspace/effect-schema.js";
import { recordedAtEffectSchema } from "../temporal/recorded-at.js";

const id = protocolIdentifierEffectSchema.check(
  Schema.isPattern(/^container_[A-Za-z0-9_-]+$/u),
);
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
  containerCreatePreviewResultEffectSchema,
  containerCreateConfirmResultEffectSchema,
  containerRenamePreviewResultEffectSchema,
  containerRenameConfirmResultEffectSchema,
]);
