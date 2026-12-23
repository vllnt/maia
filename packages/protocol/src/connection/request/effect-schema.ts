import * as Schema from "effect/Schema";

import {
  aggregateRevisionEffectSchema,
  protocolIdentifierEffectSchema as id,
  recordedAtEffectSchema,
} from "../../envelope/effect-schema.js";
import { VENDOR_EXECUTOR_IDS } from "../../executor/index.js";
import {
  gatewayApiKeyEffectSchema,
  gatewayBaseUrlEffectSchema,
  gatewayKeyEnvironmentEffectSchema,
} from "../gateway/effect-schema.js";

export const CONNECTION_SCHEMA_VERSION = "maia.connection/v1";
export const MAX_CONNECTION_PAGE_SIZE = 100;
export const MAX_CONNECTION_SESSIONS = 64;
export const MAX_CONNECTION_USAGE_WINDOWS = 8;

export const connectionExecutorEffectSchema =
  Schema.Literals(VENDOR_EXECUTOR_IDS);
/** What a record serves: one vendor executor's account, or an AI gateway any executor can use. */
const connectionRecordExecutorEffectSchema = Schema.Literals([
  ...VENDOR_EXECUTOR_IDS,
  "gateway",
]);
const connectionConfigRootKindEffectSchema = Schema.Literals([
  "maia-managed",
  "system-default",
]);
export const connectionNameEffectSchema = Schema.String.check(
  Schema.isPattern(/^[a-z][a-z0-9-]{0,62}$/u),
);
export const isConnectionName = Schema.is(connectionNameEffectSchema);
export const connectionStateEffectSchema = Schema.Literals([
  "disabled",
  "enabled",
]);
export const connectionSessionLimitEffectSchema = Schema.Int.check(
  Schema.isBetween({ maximum: MAX_CONNECTION_SESSIONS, minimum: 1 }),
);
export const connectionRevisionEffectSchema =
  aggregateRevisionEffectSchema.check(Schema.isPattern(/^[1-9]\d*$/u));

export const connectionAbsolutePathEffectSchema = Schema.String.check(
  Schema.isBetweenLength(2, 4096),
  Schema.makeFilter(
    (value) =>
      !value.includes("\u0000") &&
      (value.startsWith("/") || /^[A-Za-z]:\\/u.test(value)),
  ),
);
const connectionConfigRootEffectSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("maia-managed"),
    path: connectionAbsolutePathEffectSchema,
  }),
  Schema.Struct({ kind: Schema.Literal("system-default") }),
]);

/** A host and optional port: no scheme, path, query or credentials. */
export const connectionEndpointHostEffectSchema = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9.[\]:-]{1,260}$/u),
);
/**
 * The custom endpoint a system-default account reaches through the CLI's own
 * config (`cli-config`): the CLI's settings name the base URL and a credential
 * helper, and the CLI runs that helper itself. Maia keeps the host alone,
 * never the helper, its output or a key.
 */
const connectionEndpointEffectSchema = Schema.Struct({
  credential: Schema.Literal("cli-config"),
  host: connectionEndpointHostEffectSchema,
});

const boundedText = (maximum: number) =>
  Schema.String.check(Schema.isBetweenLength(1, maximum));

/** One rolling quota window the vendor reports: the 5-hour session or the week. */
const connectionUsageWindowEffectSchema = Schema.Struct({
  id: Schema.String.check(
    Schema.isBetweenLength(1, 64),
    Schema.isPattern(/^[a-z0-9][a-z0-9_]*$/u),
  ),
  kind: Schema.Literals(["session", "weekly", "other"]),
  resetsAt: Schema.optional(recordedAtEffectSchema),
  usedPercent: Schema.Number.check(
    Schema.isBetween({ maximum: 100, minimum: 0 }),
  ),
  windowMinutes: Schema.optional(
    Schema.Int.check(Schema.isBetween({ maximum: 527_040, minimum: 1 })),
  ),
});
/** Reset credits the vendor banked on the account; redeeming one clears the windows. */
const connectionResetCreditsEffectSchema = Schema.Struct({
  availableCount: Schema.Int.check(
    Schema.isBetween({ maximum: 1000, minimum: 0 }),
  ),
  nextCreditId: Schema.optional(boundedText(128)),
  nextExpiresAt: Schema.optional(recordedAtEffectSchema),
});
const connectionUsageUnavailableReasonEffectSchema = Schema.Literals([
  "probe_failed",
  "signed_out",
  "unsupported",
]);
/** The last usage snapshot Maia read for an account. */
export const connectionUsageEffectSchema = Schema.Struct({
  account: Schema.optional(
    Schema.Struct({
      email: Schema.optional(boundedText(320)),
      plan: Schema.optional(boundedText(64)),
    }),
  ),
  checkedAt: recordedAtEffectSchema,
  resetCredits: Schema.optional(connectionResetCreditsEffectSchema),
  unavailable: Schema.optional(
    Schema.Struct({
      message: Schema.optional(boundedText(512)),
      reason: connectionUsageUnavailableReasonEffectSchema,
    }),
  ),
  windows: Schema.Array(connectionUsageWindowEffectSchema).check(
    Schema.isMaxLength(MAX_CONNECTION_USAGE_WINDOWS),
  ),
}).check(
  Schema.makeFilter(
    (value) =>
      new Set(value.windows.map((window) => window.id)).size ===
        value.windows.length &&
      (value.unavailable === undefined || value.windows.length === 0),
  ),
);

/**
 * Where a gateway Connection sends requests; its API key never leaves the
 * Node. `keyEnv` names the Node environment variable that holds the key, read
 * at each launch; without it the key sits in the Node's secret store.
 */
const connectionGatewayEffectSchema = Schema.Struct({
  baseUrl: gatewayBaseUrlEffectSchema,
  keyEnv: Schema.optional(gatewayKeyEnvironmentEffectSchema),
});

export const connectionEffectSchema = Schema.Struct({
  configRoot: connectionConfigRootEffectSchema,
  connectionId: id,
  createdAt: recordedAtEffectSchema,
  endpoint: Schema.optional(connectionEndpointEffectSchema),
  executor: connectionRecordExecutorEffectSchema,
  gateway: Schema.optional(connectionGatewayEffectSchema),
  limitedUntil: Schema.NullOr(recordedAtEffectSchema),
  maxConcurrentSessions: connectionSessionLimitEffectSchema,
  name: connectionNameEffectSchema,
  revision: connectionRevisionEffectSchema,
  schemaVersion: Schema.Literal(CONNECTION_SCHEMA_VERSION),
  state: connectionStateEffectSchema,
  updatedAt: recordedAtEffectSchema,
  usage: Schema.optional(connectionUsageEffectSchema),
}).check(
  Schema.makeFilter(
    (value) => Date.parse(value.updatedAt) >= Date.parse(value.createdAt),
  ),
  Schema.makeFilter(
    (value) =>
      (value.executor === "gateway") === (value.gateway !== undefined) &&
      (value.executor !== "gateway" ||
        (value.configRoot.kind === "maia-managed" &&
          value.limitedUntil === null &&
          value.usage === undefined)),
    {
      expected:
        "a gateway record with a base URL and a Maia-managed root, or a vendor account without one",
    },
  ),
  Schema.makeFilter(
    (value) =>
      value.endpoint === undefined ||
      (value.executor !== "gateway" &&
        value.configRoot.kind === "system-default"),
    { expected: "an endpoint only on a system-default vendor account" },
  ),
);

/**
 * `endpointHost` records the custom endpoint a system-default account
 * reaches through the CLI's own config, as `maia setup` detected it.
 */
export const connectionCreateParametersEffectSchema = Schema.Struct({
  commandId: id,
  configRootKind: connectionConfigRootKindEffectSchema,
  endpointHost: Schema.optional(connectionEndpointHostEffectSchema),
  executor: connectionExecutorEffectSchema,
  maxConcurrentSessions: Schema.optional(connectionSessionLimitEffectSchema),
  name: connectionNameEffectSchema,
}).check(
  Schema.makeFilter(
    (value) =>
      value.endpointHost === undefined ||
      value.configRootKind === "system-default",
    { expected: "an endpoint host only on a system-default account" },
  ),
);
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
export const connectionUsageShowParametersEffectSchema = Schema.Struct({
  connectionId: id,
  refresh: Schema.optional(Schema.Boolean),
});
/**
 * How a vendor sign-in finishes: Codex in a `browser` or with a `device-code`;
 * Claude Code with a `pasted-code`, the one-time code the vendor page shows
 * after sign-in, which `connection.login.complete` hands to the waiting CLI.
 */
const connectionLoginFlowEffectSchema = Schema.Literals([
  "browser",
  "device-code",
  "pasted-code",
]);
export const connectionLoginStartParametersEffectSchema = Schema.Struct({
  commandId: id,
  connectionId: id,
  expectedRevision: connectionRevisionEffectSchema,
  flow: connectionLoginFlowEffectSchema,
});
/**
 * The one-time code a vendor page shows after sign-in: a credential-like
 * value Maia writes to the waiting CLI alone and never records, logs or
 * echoes back.
 */
const connectionLoginCodeEffectSchema = Schema.String.check(
  Schema.isBetweenLength(1, 4096),
  Schema.isPattern(/^\S+$/u),
);
export const connectionLoginCompleteParametersEffectSchema = Schema.Struct({
  authorizationCode: connectionLoginCodeEffectSchema,
  commandId: id,
  connectionId: id,
  expectedRevision: connectionRevisionEffectSchema,
  loginId: boundedText(128),
});
/**
 * Stores a gateway's base URL and the reference to its key: the key itself
 * (`apiKey`, kept in Node-private custody) or the name of a Node environment
 * variable that holds it (`apiKeyEnv`, read at launch and never copied).
 */
export const connectionGatewayCreateParametersEffectSchema = Schema.Struct({
  apiKey: Schema.optional(gatewayApiKeyEffectSchema),
  apiKeyEnv: Schema.optional(gatewayKeyEnvironmentEffectSchema),
  baseUrl: gatewayBaseUrlEffectSchema,
  commandId: id,
  maxConcurrentSessions: Schema.optional(connectionSessionLimitEffectSchema),
  name: connectionNameEffectSchema,
}).check(
  Schema.makeFilter(
    (value) => (value.apiKey === undefined) !== (value.apiKeyEnv === undefined),
    { expected: "exactly one of apiKey and apiKeyEnv" },
  ),
);
export const connectionModelsListParametersEffectSchema = Schema.Struct({
  connectionId: id,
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
  Schema.Struct({
    method: Schema.Literal("connection.usage.show"),
    parameters: connectionUsageShowParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("connection.login.start"),
    parameters: connectionLoginStartParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("connection.gateway.create"),
    parameters: connectionGatewayCreateParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("connection.models.list"),
    parameters: connectionModelsListParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("connection.login.complete"),
    parameters: connectionLoginCompleteParametersEffectSchema,
  }),
]);
