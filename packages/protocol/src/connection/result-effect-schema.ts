import * as Schema from "effect/Schema";

import { commandReceiptEffectSchema } from "../command-receipt/effect-schema.js";
import {
  protocolIdentifierEffectSchema as id,
  recordedAtEffectSchema,
} from "../envelope/effect-schema.js";

import {
  connectionModelDisplayNameEffectSchema,
  connectionModelIdEffectSchema,
  MAX_CONNECTION_MODELS,
} from "./gateway-effect-schema.js";
import {
  connectionEffectSchema,
  connectionRevisionEffectSchema,
  MAX_CONNECTION_PAGE_SIZE,
} from "./request-effect-schema.js";

const boundedText = (maximum: number) =>
  Schema.String.check(Schema.isBetweenLength(1, maximum));

const mutation = {
  commandId: id,
  connection: connectionEffectSchema,
  delivery: Schema.Literals(["duplicate", "new"]),
  receipt: commandReceiptEffectSchema,
};
const creation = Schema.Struct({
  ...mutation,
  method: Schema.Literal("connection.create"),
});
const gatewayCreation = Schema.Struct({
  ...mutation,
  /**
   * What this call did with the key it carried: `stored` it, `kept` the key
   * an earlier call stored, or `referenced` an environment variable that
   * holds it, so Maia holds no copy. Never the key itself.
   */
  keyCustody: Schema.Literals(["kept", "referenced", "stored"]),
  method: Schema.Literal("connection.gateway.create"),
});
const stateChange = Schema.Struct({
  ...mutation,
  expectedRevision: connectionRevisionEffectSchema,
  method: Schema.Literal("connection.state.set"),
});
const capacityChange = Schema.Struct({
  ...mutation,
  expectedRevision: connectionRevisionEffectSchema,
  method: Schema.Literal("connection.capacity.set"),
});
/** A sign-in page the operator opens: `https://` alone, never a script or plain `http:` link. */
const secureUrl = boundedText(2048).check(Schema.isPattern(/^https:\/\/\S+$/u));
/** What the operator must open or type to finish a vendor sign-in. */
const connectionLoginEffectSchema = Schema.Struct({
  authUrl: Schema.optional(secureUrl),
  expiresAt: recordedAtEffectSchema,
  loginId: boundedText(128),
  userCode: Schema.optional(boundedText(64)),
  verificationUrl: Schema.optional(boundedText(2048)),
});
const loginStart = Schema.Struct({
  ...mutation,
  expectedRevision: connectionRevisionEffectSchema,
  login: connectionLoginEffectSchema,
  method: Schema.Literal("connection.login.start"),
});
/** A finished sign-in: the account's record, never the code that finished it. */
const loginCompletion = Schema.Struct({
  ...mutation,
  expectedRevision: connectionRevisionEffectSchema,
  method: Schema.Literal("connection.login.complete"),
});
const receiptMatches = (
  value:
    | typeof capacityChange.Type
    | typeof creation.Type
    | typeof gatewayCreation.Type
    | typeof loginCompletion.Type
    | typeof loginStart.Type
    | typeof stateChange.Type,
): boolean =>
  value.receipt.commandId === value.commandId &&
  value.receipt.method === value.method &&
  value.receipt.target.type === "connection" &&
  value.receipt.target.id === value.connection.connectionId &&
  value.receipt.aggregateRevision === value.connection.revision;
const advancedByOne = (value: {
  readonly connection: { readonly revision: string };
  readonly expectedRevision: string;
}): boolean =>
  BigInt(value.connection.revision) === BigInt(value.expectedRevision) + 1n;

export const connectionCreateResultEffectSchema = creation.check(
  Schema.makeFilter(
    (value) => receiptMatches(value) && value.connection.revision === "1",
  ),
);
export const connectionGatewayCreateResultEffectSchema = gatewayCreation.check(
  Schema.makeFilter(
    (value) =>
      receiptMatches(value) &&
      value.connection.revision === "1" &&
      value.connection.executor === "gateway",
  ),
);
/**
 * An effort level a listed model takes, by the name its source gives: a
 * short lowercase word. A Session still takes a level its executor
 * defines (`SESSION_EFFORT_LEVELS`); the Node lists no other.
 */
const modelEffortEffectSchema = Schema.String.check(
  Schema.isPattern(/^[a-z][a-z0-9-]{0,31}$/u),
);
/**
 * One model a Connection lists; the id is what `session create --model`
 * takes. A source that says which effort levels the model takes lists them,
 * each once, with the one it runs when a Session names none
 * (`defaultEffort`, among them); a model without `efforts` takes any level
 * its executor defines; an empty list offers no explicit effort level.
 */
const connectionModelEffectSchema = Schema.Struct({
  defaultEffort: Schema.optional(modelEffortEffectSchema),
  displayName: Schema.optional(connectionModelDisplayNameEffectSchema),
  efforts: Schema.optional(Schema.Array(modelEffortEffectSchema)),
  id: connectionModelIdEffectSchema,
}).check(
  Schema.makeFilter(
    ({ defaultEffort, efforts }) =>
      (efforts === undefined || new Set(efforts).size === efforts.length) &&
      (defaultEffort === undefined ||
        efforts?.includes(defaultEffort) === true),
  ),
);
/**
 * A bounded read of the models a Connection offers. `format` says where the
 * list came from: a gateway's `/v1/models` in `anthropic` or `openai` form,
 * the vendor CLI itself (`executor`, Codex's app-server `model/list`), or
 * Maia's short list for a CLI that lists none (`declared`, kept by the
 * Node). `omitted` counts entries Maia could not use as a model id;
 * `truncated` says the source listed more than Maia keeps, or has another
 * page.
 */
export const connectionModelsListResultEffectSchema = Schema.Struct({
  connectionId: id,
  format: Schema.Literals(["anthropic", "declared", "executor", "openai"]),
  method: Schema.Literal("connection.models.list"),
  models: Schema.Array(connectionModelEffectSchema).check(
    Schema.isMaxLength(MAX_CONNECTION_MODELS),
  ),
  omitted: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  truncated: Schema.Boolean,
}).check(
  Schema.makeFilter(
    (value) =>
      new Set(value.models.map((model) => model.id)).size ===
      value.models.length,
  ),
);
export const connectionStateSetResultEffectSchema = stateChange.check(
  Schema.makeFilter((value) => receiptMatches(value) && advancedByOne(value)),
);
export const connectionCapacitySetResultEffectSchema = capacityChange.check(
  Schema.makeFilter((value) => receiptMatches(value) && advancedByOne(value)),
);
export const connectionLoginStartResultEffectSchema = loginStart.check(
  Schema.makeFilter(
    (value) =>
      receiptMatches(value) &&
      advancedByOne(value) &&
      (value.login.authUrl !== undefined ||
        (value.login.userCode !== undefined &&
          value.login.verificationUrl !== undefined)),
  ),
);
export const connectionLoginCompleteResultEffectSchema = loginCompletion.check(
  Schema.makeFilter((value) => receiptMatches(value) && advancedByOne(value)),
);
export const connectionUsageShowResultEffectSchema = Schema.Struct({
  connection: connectionEffectSchema,
  method: Schema.Literal("connection.usage.show"),
}).check(Schema.makeFilter((value) => value.connection.usage !== undefined));
export const connectionListResultEffectSchema = Schema.Struct({
  items: Schema.Array(connectionEffectSchema).check(
    Schema.isMaxLength(MAX_CONNECTION_PAGE_SIZE),
  ),
  method: Schema.Literal("connection.list"),
  nextCursor: Schema.optional(id),
}).check(
  Schema.makeFilter(
    (value) =>
      new Set(value.items.map((item) => item.connectionId)).size ===
        value.items.length &&
      (value.nextCursor === undefined || value.items.length > 0),
  ),
);
export const connectionShowResultEffectSchema = Schema.Struct({
  connection: connectionEffectSchema,
  method: Schema.Literal("connection.show"),
});
export const connectionResultEffectSchema = Schema.Union([
  connectionCapacitySetResultEffectSchema,
  connectionCreateResultEffectSchema,
  connectionGatewayCreateResultEffectSchema,
  connectionListResultEffectSchema,
  connectionLoginCompleteResultEffectSchema,
  connectionLoginStartResultEffectSchema,
  connectionModelsListResultEffectSchema,
  connectionShowResultEffectSchema,
  connectionStateSetResultEffectSchema,
  connectionUsageShowResultEffectSchema,
]);
