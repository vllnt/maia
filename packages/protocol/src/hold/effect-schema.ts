import * as Schema from "effect/Schema";

import { aggregateRevisionEffectSchema } from "../aggregate/revision-effect-schema.js";
import { commandReceiptEffectSchema } from "../command-receipt/effect-schema.js";
import { protocolIdentifierEffectSchema as id } from "../envelope/envelope-effect-schema.js";
import { displayNameEffectSchema } from "../project-workspace/effect-schema.js";
import { recordedAtEffectSchema } from "../temporal/recorded-at.js";

export const HOLD_SCHEMA_VERSION = "maia.hold/v1";
/** The typed error code of an admission an active hold rejects. */
export const HOLD_ADMISSION_ERROR_CODE = "held";
/** The bound on the exact targets of one hold; no `all` target exists. */
export const MAX_HOLD_TARGETS = 64;
/** The bound on the running Sessions one preview or stop names. */
export const MAX_HOLD_SESSIONS = 64;
export const MAX_HOLD_PAGE_SIZE = 100;

export const holdIdentifierEffectSchema = id.check(
  Schema.isPattern(/^hold_[a-f0-9]{32}$/u),
);
const holdIdentifier = holdIdentifierEffectSchema;
const revision = aggregateRevisionEffectSchema.check(
  Schema.isPattern(/^[1-9]\d*$/u),
);
const proof = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{43}$/u));
const digest = Schema.String.check(Schema.isPattern(/^sha256:[a-f0-9]{64}$/u));

/** A hold names one exact Project or account (Connection). */
export const holdTargetEffectSchema = Schema.Struct({
  id,
  kind: Schema.Literals(["connection", "project"]),
});
/** `keep` rejects new work; `stop` also stops the Sessions running on a target. */
export const holdRunningEffectSchema = Schema.Literals(["keep", "stop"]);
export const holdStateEffectSchema = Schema.Literals(["active", "released"]);

const uniqueTargets = (
  targets: readonly (typeof holdTargetEffectSchema.Type)[],
): boolean =>
  new Set(targets.map((target) => `${target.kind}:${target.id}`)).size ===
  targets.length;
const targets = Schema.Array(holdTargetEffectSchema).check(
  Schema.isMinLength(1),
  Schema.isMaxLength(MAX_HOLD_TARGETS),
  Schema.makeFilter(uniqueTargets, { expected: "unique hold targets" }),
);
const uniqueIdentifiers = (values: readonly string[]): boolean =>
  new Set(values).size === values.length;

export const holdEffectSchema = Schema.Struct({
  createdAt: recordedAtEffectSchema,
  id: holdIdentifier,
  reason: displayNameEffectSchema,
  revision,
  running: holdRunningEffectSchema,
  schemaVersion: Schema.Literal(HOLD_SCHEMA_VERSION),
  state: holdStateEffectSchema,
  targets,
  updatedAt: recordedAtEffectSchema,
}).check(
  Schema.makeFilter(
    (value) =>
      Date.parse(value.createdAt) <= Date.parse(value.updatedAt) &&
      (value.state === "active") === (value.revision === "1"),
  ),
);

/** A Session running on a held target, as a preview shows it. */
export const holdSessionEffectSchema = Schema.Struct({
  connectionId: Schema.optional(id),
  projectId: id,
  sessionId: id,
  state: Schema.Literals(["recovering", "running", "starting"]),
});
const sessions = Schema.Array(holdSessionEffectSchema).check(
  Schema.isMaxLength(MAX_HOLD_SESSIONS),
  Schema.makeFilter(
    (values) => uniqueIdentifiers(values.map((value) => value.sessionId)),
    { expected: "unique Sessions" },
  ),
);
const stoppedSessionIds = Schema.Array(id).check(
  Schema.isMaxLength(MAX_HOLD_SESSIONS),
  Schema.makeFilter(uniqueIdentifiers, { expected: "unique Sessions" }),
);

export const holdListParametersEffectSchema = Schema.Struct({
  afterCursor: Schema.optional(id),
  limit: Schema.Int.check(
    Schema.isBetween({ maximum: MAX_HOLD_PAGE_SIZE, minimum: 1 }),
  ),
  state: Schema.optional(holdStateEffectSchema),
});
export const holdListResultEffectSchema = Schema.Struct({
  items: Schema.Array(holdEffectSchema).check(
    Schema.isMaxLength(MAX_HOLD_PAGE_SIZE),
  ),
  method: Schema.Literal("hold.list"),
  nextCursor: Schema.optional(id),
}).check(
  Schema.makeFilter((value) =>
    uniqueIdentifiers(value.items.map((item) => item.id)),
  ),
);

const place = {
  commandId: id,
  reason: displayNameEffectSchema,
  running: holdRunningEffectSchema,
  targets,
};
const release = {
  commandId: id,
  expectedRevision: revision,
  holdId: holdIdentifier,
};
const confirmation = { inputDigest: digest, proof };
const issued = {
  ...confirmation,
  actorId: id,
  expiresAt: recordedAtEffectSchema,
  issuedAt: recordedAtEffectSchema,
};
const forward = (value: {
  readonly expiresAt: string;
  readonly issuedAt: string;
}) => Date.parse(value.issuedAt) < Date.parse(value.expiresAt);

export const holdPlacePreviewParametersEffectSchema = Schema.Struct(place);
export const holdPlaceConfirmParametersEffectSchema = Schema.Struct({
  ...place,
  ...confirmation,
});
export const holdReleasePreviewParametersEffectSchema = Schema.Struct(release);
export const holdReleaseConfirmParametersEffectSchema = Schema.Struct({
  ...release,
  ...confirmation,
});

/** The preview lists the Sessions running on the targets now; `stop` binds them. */
export const holdPlacePreviewResultEffectSchema = Schema.Struct({
  ...place,
  ...issued,
  holdId: holdIdentifier,
  method: Schema.Literal("hold.place.preview"),
  sessions,
}).check(Schema.makeFilter(forward));
export const holdReleasePreviewResultEffectSchema = Schema.Struct({
  ...release,
  ...issued,
  method: Schema.Literal("hold.release.preview"),
  targets,
}).check(Schema.makeFilter(forward));

const confirmed = {
  actorId: id,
  commandId: id,
  delivery: Schema.Literals(["new", "duplicate"]),
  hold: holdEffectSchema,
  inputDigest: digest,
  receipt: commandReceiptEffectSchema,
};
const receiptMatches = (value: {
  readonly actorId: string;
  readonly commandId: string;
  readonly hold: typeof holdEffectSchema.Type;
  readonly method: string;
  readonly receipt: typeof commandReceiptEffectSchema.Type;
}) =>
  value.receipt.actorId === value.actorId &&
  value.receipt.commandId === value.commandId &&
  value.receipt.method === value.method &&
  value.receipt.target.type === "hold" &&
  value.receipt.target.id === value.hold.id &&
  value.receipt.aggregateRevision === value.hold.revision &&
  value.receipt.createdAt === value.hold.updatedAt;

export const holdPlaceConfirmResultEffectSchema = Schema.Struct({
  ...confirmed,
  method: Schema.Literal("hold.place.confirm"),
  stoppedSessionIds,
}).check(
  Schema.makeFilter(
    (value) =>
      receiptMatches(value) &&
      value.hold.state === "active" &&
      value.hold.createdAt === value.hold.updatedAt &&
      (value.hold.running === "stop" || value.stoppedSessionIds.length === 0),
  ),
);
export const holdReleaseConfirmResultEffectSchema = Schema.Struct({
  ...confirmed,
  expectedRevision: revision,
  method: Schema.Literal("hold.release.confirm"),
}).check(
  Schema.makeFilter(
    (value) =>
      receiptMatches(value) &&
      value.hold.state === "released" &&
      BigInt(value.hold.revision) === BigInt(value.expectedRevision) + 1n,
  ),
);

export const holdRequestEffectSchema = Schema.Union([
  Schema.Struct({
    method: Schema.Literal("hold.list"),
    parameters: holdListParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("hold.place.preview"),
    parameters: holdPlacePreviewParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("hold.place.confirm"),
    parameters: holdPlaceConfirmParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("hold.release.preview"),
    parameters: holdReleasePreviewParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("hold.release.confirm"),
    parameters: holdReleaseConfirmParametersEffectSchema,
  }),
]);
export const holdResultEffectSchema = Schema.Union([
  holdListResultEffectSchema,
  holdPlacePreviewResultEffectSchema,
  holdPlaceConfirmResultEffectSchema,
  holdReleasePreviewResultEffectSchema,
  holdReleaseConfirmResultEffectSchema,
]);
