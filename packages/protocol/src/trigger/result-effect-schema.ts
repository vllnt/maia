import * as Schema from "effect/Schema";

import { commandReceiptEffectSchema } from "../command-receipt/effect-schema.js";
import { protocolIdentifierEffectSchema as id } from "../envelope/effect-schema.js";

import {
  MAX_TRIGGER_CANCEL,
  MAX_TRIGGER_LIST,
  TRIGGER_AGGREGATE_TYPE,
  TRIGGER_SHOW_FIRES,
} from "./policy.js";
import {
  triggerEffectSchema,
  triggerFireEffectSchema,
} from "./request-effect-schema.js";

const receiptBound = <
  TValue extends {
    readonly commandId: string;
    readonly method: string;
    readonly receipt: {
      readonly commandId: string;
      readonly method: string;
      readonly target: { readonly id: string; readonly type: string };
    };
  },
>(
  sessionIdOf: (value: TValue) => string | undefined,
) =>
  Schema.makeFilter(
    (value: TValue) =>
      value.receipt.commandId === value.commandId &&
      value.receipt.method === value.method &&
      value.receipt.target.type === TRIGGER_AGGREGATE_TYPE &&
      value.receipt.target.id === sessionIdOf(value),
    { expected: "a result bound to its receipt on the Session's triggers" },
  );

const commandResultFields = {
  commandId: id,
  delivery: Schema.Literals(["duplicate", "new"]),
  receipt: commandReceiptEffectSchema,
};

export const triggerCreateResultEffectSchema = Schema.Struct({
  ...commandResultFields,
  method: Schema.Literal("trigger.create"),
  trigger: triggerEffectSchema,
}).check(receiptBound((value) => value.trigger.sessionId));

export const triggerListResultEffectSchema = Schema.Struct({
  items: Schema.Array(triggerEffectSchema).check(
    Schema.isMaxLength(MAX_TRIGGER_LIST),
  ),
  method: Schema.Literal("trigger.list"),
});

export const triggerShowResultEffectSchema = Schema.Struct({
  /** The newest fires, newest first. */
  fires: Schema.Array(triggerFireEffectSchema).check(
    Schema.isMaxLength(TRIGGER_SHOW_FIRES),
  ),
  method: Schema.Literal("trigger.show"),
  trigger: triggerEffectSchema,
});

export const triggerCancelResultEffectSchema = Schema.Struct({
  ...commandResultFields,
  method: Schema.Literal("trigger.cancel"),
  /** Each named trigger as it stands after the cancel. */
  triggers: Schema.Array(triggerEffectSchema).check(
    Schema.isBetweenLength(1, MAX_TRIGGER_CANCEL),
  ),
}).check(
  receiptBound(({ triggers }) =>
    triggers.every(({ sessionId }) => sessionId === triggers[0]?.sessionId)
      ? triggers[0]?.sessionId
      : undefined,
  ),
);

export const triggerResultEffectSchema = Schema.Union([
  triggerCreateResultEffectSchema,
  triggerListResultEffectSchema,
  triggerShowResultEffectSchema,
  triggerCancelResultEffectSchema,
]);
