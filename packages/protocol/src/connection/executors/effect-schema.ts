import * as Schema from "effect/Schema";

import { EXECUTOR_CAPABILITIES } from "../../executor/index.js";
import {
  connectionModelIdEffectSchema,
  MAX_CONNECTION_MODELS,
} from "../gateway/effect-schema.js";
import { connectionEffectSchema } from "../request/effect-schema.js";

/** A registered executor id: lowercase kebab text; the Node's registry decides which ids exist. */
const executorIdEffectSchema = Schema.String.check(
  Schema.isPattern(/^[a-z][a-z0-9-]{0,62}$/u),
);

/**
 * What Maia knows of an account's sign-in, from its usage probe alone: a read
 * that answered is `signed-in`, a probe the vendor refused for lack of a login
 * is `signed-out`, and an account never read, or one whose probe failed for
 * another reason, is `unknown`.
 */
const executorLoginEffectSchema = Schema.Literals([
  "signed-in",
  "signed-out",
  "unknown",
]);

/**
 * One account an executor runs on, with its sign-in state and the models a
 * Session may name. A vendor account lists none: the vendor picks its model.
 */
const executorConnectionEffectSchema = Schema.Struct({
  connection: connectionEffectSchema,
  login: executorLoginEffectSchema,
  models: Schema.Array(connectionModelIdEffectSchema).check(
    Schema.isMaxLength(MAX_CONNECTION_MODELS),
  ),
});

const MAX_EXECUTOR_ENTRIES = 64;
export const MAX_EXECUTOR_CONNECTIONS = 256;
/** The longest reason an unavailable executor reports, in UTF-16 code units. */
export const MAX_EXECUTOR_UNAVAILABLE_REASON_LENGTH = 512;

/**
 * One registered executor: what it declares it can do and the oldest
 * `MAX_EXECUTOR_CONNECTIONS` vendor accounts it runs on. `unavailable` says
 * why it cannot run a Session on this Node now, such as a missing binary or
 * one no person approved; an executor that can run one carries none.
 */
const executorEntryEffectSchema = Schema.Struct({
  capabilities: Schema.Array(Schema.Literals(EXECUTOR_CAPABILITIES)).check(
    Schema.isMaxLength(EXECUTOR_CAPABILITIES.length),
  ),
  connections: Schema.Array(executorConnectionEffectSchema).check(
    Schema.isMaxLength(MAX_EXECUTOR_CONNECTIONS),
  ),
  executor: executorIdEffectSchema,
  unavailable: Schema.optional(
    Schema.Struct({
      reason: Schema.String.check(
        Schema.isBetweenLength(1, MAX_EXECUTOR_UNAVAILABLE_REASON_LENGTH),
      ),
    }),
  ),
});

/**
 * `refresh` reads each vendor account now, within the fleet ask deadline, and
 * stores what it read; without it the Node answers from the last reading it
 * stored, which a client dates by the reading's own `checkedAt`.
 */
const refreshEffectSchema = Schema.optional(Schema.Boolean);

export const connectionExecutorsListParametersEffectSchema = Schema.Struct({
  refresh: refreshEffectSchema,
});
export const connectionExecutorsShowParametersEffectSchema = Schema.Struct({
  executor: executorIdEffectSchema,
  refresh: refreshEffectSchema,
});

export const connectionExecutorsListResultEffectSchema = Schema.Struct({
  executors: Schema.Array(executorEntryEffectSchema).check(
    Schema.isMaxLength(MAX_EXECUTOR_ENTRIES),
  ),
  method: Schema.Literal("connection.executors.list"),
});
export const connectionExecutorsShowResultEffectSchema = Schema.Struct({
  executor: executorEntryEffectSchema,
  method: Schema.Literal("connection.executors.show"),
});

export const connectionExecutorsRequestEffectSchema = Schema.Union([
  Schema.Struct({
    method: Schema.Literal("connection.executors.list"),
    parameters: connectionExecutorsListParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("connection.executors.show"),
    parameters: connectionExecutorsShowParametersEffectSchema,
  }),
]);
export const connectionExecutorsResultEffectSchema = Schema.Union([
  connectionExecutorsListResultEffectSchema,
  connectionExecutorsShowResultEffectSchema,
]);
