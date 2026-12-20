import * as Schema from "effect/Schema";

import {
  protocolIdentifierEffectSchema,
  recordedAtEffectSchema,
} from "../../../envelope/effect-schema.js";
import {
  acknowledged,
  commandFields,
  terminalFields,
  unknownMutation,
} from "../mutation/effect-schema.js";
import {
  boundedInt,
  liveTerminalExecutionCapabilityEffectSchema,
} from "../session/effect-schema.js";
import {
  MAX_TERMINAL_CONTROLLER_LEASE_MS,
  MAX_TERMINAL_CONTROLLER_REQUESTS_PER_TERMINAL,
  MAX_TERMINAL_GENERATION,
  MIN_TERMINAL_CONTROLLER_LEASE_MS,
} from "../session/index.js";

const controllerRequestFields = {
  capability: liveTerminalExecutionCapabilityEffectSchema,
  expiresAt: recordedAtEffectSchema,
  id: protocolIdentifierEffectSchema,
  requestedAt: recordedAtEffectSchema,
  terminalGeneration: boundedInt(1, MAX_TERMINAL_GENERATION),
  terminalId: protocolIdentifierEffectSchema,
};

export const liveTerminalControllerRequestEffectSchema = Schema.Union([
  Schema.Struct({
    ...controllerRequestFields,
    position: boundedInt(1, MAX_TERMINAL_CONTROLLER_REQUESTS_PER_TERMINAL),
    state: Schema.Literal("pending"),
  }),
  Schema.Struct({
    ...controllerRequestFields,
    state: Schema.Literal("ready"),
  }),
  Schema.Struct({
    ...controllerRequestFields,
    reason: Schema.Literals(["expired", "policy", "queue_saturated"]),
    state: Schema.Literal("denied"),
  }),
]);

export const liveTerminalControllerRequestShowParametersEffectSchema =
  Schema.Struct({
    controllerRequestId: protocolIdentifierEffectSchema,
    terminalGeneration: boundedInt(1, MAX_TERMINAL_GENERATION),
    terminalId: protocolIdentifierEffectSchema,
  });

export const liveTerminalControllerRequestParametersEffectSchema =
  Schema.Struct({
    ...commandFields,
    ...terminalFields,
    requestedLeaseDurationMs: boundedInt(
      MIN_TERMINAL_CONTROLLER_LEASE_MS,
      MAX_TERMINAL_CONTROLLER_LEASE_MS,
    ),
    terminalGeneration: boundedInt(1, MAX_TERMINAL_GENERATION),
  });

const liveTerminalControllerRequestAcknowledgedResultEffectSchema =
  acknowledged({
    controllerRequest: liveTerminalControllerRequestEffectSchema,
    method: Schema.Literal("terminal.controller.request"),
  }).check(
    Schema.makeFilter(
      (value) =>
        value.receipt.method === value.method &&
        value.receipt.operation === "controller.request" &&
        value.receipt.terminalGeneration ===
          value.controllerRequest.terminalGeneration &&
        value.receipt.terminalId === value.controllerRequest.terminalId,
      { expected: "a controller request matching its mutation receipt" },
    ),
  );

export const liveTerminalControllerRequestResultEffectSchema = Schema.Union([
  liveTerminalControllerRequestAcknowledgedResultEffectSchema,
  unknownMutation("terminal.controller.request", "controller.request"),
]);

export const liveTerminalControllerRequestShowResultEffectSchema =
  Schema.Struct({
    controllerRequest: liveTerminalControllerRequestEffectSchema,
    method: Schema.Literal("terminal.controller.request.show"),
  });
