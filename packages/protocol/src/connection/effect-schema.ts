import * as Schema from "effect/Schema";

import { aggregateRevisionEffectSchema } from "../aggregate/revision-effect-schema.js";
import { protocolIdentifierEffectSchema as id } from "../envelope/envelope-effect-schema.js";
import { recordedAtEffectSchema } from "../temporal/recorded-at.js";

export const CONNECTION_SCHEMA_VERSION = "maia.connection/v1";
export const MAX_CONNECTION_PAGE_SIZE = 100;
export const MAX_CONNECTION_SESSIONS = 16;

export const connectionExecutorEffectSchema = Schema.Literals([
  "claude-code",
  "codex-cli",
]);
export const connectionConfigRootKindEffectSchema = Schema.Literals([
  "maia-managed",
  "system-default",
]);
export const connectionNameEffectSchema = Schema.String.check(
  Schema.isPattern(/^[a-z][a-z0-9-]{0,62}$/u),
);
export const connectionStateEffectSchema = Schema.Literals([
  "disabled",
  "enabled",
]);
export const connectionSessionLimitEffectSchema = Schema.Int.check(
  Schema.isBetween({ maximum: MAX_CONNECTION_SESSIONS, minimum: 1 }),
);
export const connectionRevisionEffectSchema =
  aggregateRevisionEffectSchema.check(Schema.isPattern(/^[1-9]\d*$/u));

const absolutePath = Schema.String.check(
  Schema.isLengthBetween(2, 4096),
  Schema.makeFilter(
    (value) =>
      !value.includes("\u0000") &&
      (value.startsWith("/") || /^[A-Za-z]:\\/u.test(value)),
  ),
);
export const connectionConfigRootEffectSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("maia-managed"), path: absolutePath }),
  Schema.Struct({ kind: Schema.Literal("system-default") }),
]);

export const connectionEffectSchema = Schema.Struct({
  configRoot: connectionConfigRootEffectSchema,
  connectionId: id,
  createdAt: recordedAtEffectSchema,
  executor: connectionExecutorEffectSchema,
  limitedUntil: Schema.NullOr(recordedAtEffectSchema),
  maxConcurrentSessions: connectionSessionLimitEffectSchema,
  name: connectionNameEffectSchema,
  revision: connectionRevisionEffectSchema,
  schemaVersion: Schema.Literal(CONNECTION_SCHEMA_VERSION),
  state: connectionStateEffectSchema,
  updatedAt: recordedAtEffectSchema,
}).check(
  Schema.makeFilter(
    (value) => Date.parse(value.updatedAt) >= Date.parse(value.createdAt),
  ),
);

export const connectionCreateParametersEffectSchema = Schema.Struct({
  commandId: id,
  configRootKind: connectionConfigRootKindEffectSchema,
  executor: connectionExecutorEffectSchema,
  maxConcurrentSessions: Schema.optional(connectionSessionLimitEffectSchema),
  name: connectionNameEffectSchema,
});
export const connectionListParametersEffectSchema = Schema.Struct({
  afterCursor: Schema.optional(id),
  limit: Schema.Int.check(
    Schema.isBetween({ maximum: MAX_CONNECTION_PAGE_SIZE, minimum: 1 }),
  ),
});
export const connectionShowParametersEffectSchema = Schema.Struct({
  connectionId: id,
});
export const connectionStateSetParametersEffectSchema = Schema.Struct({
  commandId: id,
  connectionId: id,
  expectedRevision: connectionRevisionEffectSchema,
  state: connectionStateEffectSchema,
});
export const connectionCapacitySetParametersEffectSchema = Schema.Struct({
  commandId: id,
  connectionId: id,
  expectedRevision: connectionRevisionEffectSchema,
  maxConcurrentSessions: connectionSessionLimitEffectSchema,
});

export const connectionRequestEffectSchema = Schema.Union([
  Schema.Struct({
    method: Schema.Literal("connection.create"),
    parameters: connectionCreateParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("connection.list"),
    parameters: connectionListParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("connection.show"),
    parameters: connectionShowParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("connection.state.set"),
    parameters: connectionStateSetParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("connection.capacity.set"),
    parameters: connectionCapacitySetParametersEffectSchema,
  }),
]);
