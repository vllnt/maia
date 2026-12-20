import * as Schema from "effect/Schema";

import {
  aggregateRevisionEffectSchema,
  protocolIdentifierEffectSchema,
  recordedAtEffectSchema,
} from "../../../envelope/effect-schema.js";
import {
  acknowledged,
  commandFields,
  expectedRevisionFields,
  fencedMutationFields,
  terminalFields,
  unknownMutation,
} from "../mutation/effect-schema.js";
import {
  boundedInt,
  liveTerminalExecutionCapabilityEffectSchema,
} from "../session/effect-schema.js";
import {
  MAX_TERMINAL_CONTROLLER_LEASE_MS,
  MAX_TERMINAL_GENERATION,
  MIN_TERMINAL_CONTROLLER_LEASE_MS,
} from "../session/index.js";

const controllerLeaseFields = {
  capability: liveTerminalExecutionCapabilityEffectSchema,
  epoch: aggregateRevisionEffectSchema,
  expiresAt: recordedAtEffectSchema,
  id: protocolIdentifierEffectSchema,
  revision: aggregateRevisionEffectSchema,
  terminalGeneration: boundedInt(1, MAX_TERMINAL_GENERATION),
  terminalId: protocolIdentifierEffectSchema,
};

export const liveTerminalControllerLeaseEffectSchema = Schema.Union([
  Schema.Struct({
    ...controllerLeaseFields,
    state: Schema.Literal("active"),
  }),
  Schema.Struct({
    ...controllerLeaseFields,
    state: Schema.Literals(["expired", "released", "revoked"]),
  }),
]);

export const liveTerminalControllerAcquireParametersEffectSchema =
  Schema.Struct({
    ...commandFields,
    ...expectedRevisionFields,
    ...terminalFields,
    controllerRequestId: protocolIdentifierEffectSchema,
    terminalGeneration: boundedInt(1, MAX_TERMINAL_GENERATION),
  });

export const liveTerminalControllerRenewParametersEffectSchema = Schema.Struct({
  ...fencedMutationFields,
  requestedLeaseDurationMs: boundedInt(
    MIN_TERMINAL_CONTROLLER_LEASE_MS,
    MAX_TERMINAL_CONTROLLER_LEASE_MS,
  ),
});

export const liveTerminalControllerReleaseParametersEffectSchema =
  Schema.Struct(fencedMutationFields);

const controllerLeaseResult = <
  const TMethod extends
    | "terminal.controller.acquire"
    | "terminal.controller.release"
    | "terminal.controller.renew",
  const TOperation extends
    "controller.acquire" | "controller.release" | "controller.renew",
>(
  method: TMethod,
  operation: TOperation,
) =>
  Schema.Union([
    acknowledged({
      lease: liveTerminalControllerLeaseEffectSchema,
      method: Schema.Literal(method),
    }).check(
      Schema.makeFilter(
        (value) =>
          value.receipt.method === value.method &&
          value.receipt.operation === operation &&
          value.receipt.terminalGeneration === value.lease.terminalGeneration &&
          value.receipt.terminalId === value.lease.terminalId,
        { expected: `a ${operation} lease matching its mutation receipt` },
      ),
    ),
    unknownMutation(method, operation),
  ]);

export const liveTerminalControllerAcquireResultEffectSchema =
  controllerLeaseResult("terminal.controller.acquire", "controller.acquire");
export const liveTerminalControllerRenewResultEffectSchema =
  controllerLeaseResult("terminal.controller.renew", "controller.renew");
export const liveTerminalControllerReleaseResultEffectSchema =
  controllerLeaseResult("terminal.controller.release", "controller.release");
