import * as Schema from "effect/Schema";

import {
  protocolIdentifierEffectSchema,
  recordedAtEffectSchema,
} from "../../../envelope/effect-schema.js";
import {
  commandFields,
  liveTerminalMutationReceiptEffectSchema,
  restartMutationReceiptEffectSchema,
  terminalFields,
} from "../mutation/effect-schema.js";
import {
  boundedInt,
  liveTerminalSessionEffectSchema,
} from "../session/effect-schema.js";
import {
  MAX_TERMINAL_GENERATION,
  MAX_TERMINAL_MUTATION_SEQUENCE,
} from "../session/index.js";

export const liveTerminalReconcileParametersEffectSchema = Schema.Union([
  Schema.Struct({
    ...commandFields,
    mutationSequence: boundedInt(1, MAX_TERMINAL_MUTATION_SEQUENCE),
    operation: Schema.Literals([
      "close",
      "controller.acquire",
      "controller.release",
      "controller.renew",
      "controller.request",
      "create",
      "delete",
      "resize",
      "signal",
      "write",
    ]),
    terminalGeneration: boundedInt(1, MAX_TERMINAL_GENERATION),
    ...terminalFields,
  }),
  Schema.Struct({
    ...commandFields,
    mutationSequence: boundedInt(1, MAX_TERMINAL_MUTATION_SEQUENCE),
    operation: Schema.Literal("restart"),
    plannedTargetTerminalGeneration: boundedInt(1, MAX_TERMINAL_GENERATION),
    sourceTerminalGeneration: boundedInt(1, MAX_TERMINAL_GENERATION),
    ...terminalFields,
  }).check(
    Schema.makeFilter(
      (value) =>
        value.sourceTerminalGeneration < MAX_TERMINAL_GENERATION &&
        value.plannedTargetTerminalGeneration ===
          value.sourceTerminalGeneration + 1,
      { expected: "a restart reconciliation for the planned next generation" },
    ),
  ),
]);

const reconciliationIdentityFields = {
  commandId: protocolIdentifierEffectSchema,
  mutationSequence: boundedInt(1, MAX_TERMINAL_MUTATION_SEQUENCE),
  operation: Schema.Literals([
    "close",
    "controller.acquire",
    "controller.release",
    "controller.renew",
    "controller.request",
    "create",
    "delete",
    "resize",
    "signal",
    "write",
  ]),
  originalReplay: Schema.Literal("forbidden"),
  terminalGeneration: boundedInt(1, MAX_TERMINAL_GENERATION),
  terminalId: protocolIdentifierEffectSchema,
};

const liveTerminalOrdinaryReconcileResultEffectSchema = Schema.Union([
  Schema.Struct({
    checkedAt: recordedAtEffectSchema,
    ...reconciliationIdentityFields,
    method: Schema.Literal("terminal.mutation.reconcile"),
    next: Schema.Literal("new-mutation-only"),
    receipt: liveTerminalMutationReceiptEffectSchema,
    state: Schema.Literal("acknowledged"),
    terminal: liveTerminalSessionEffectSchema,
  }),
  Schema.Struct({
    checkedAt: recordedAtEffectSchema,
    ...reconciliationIdentityFields,
    method: Schema.Literal("terminal.mutation.reconcile"),
    next: Schema.Literal("new-mutation-only"),
    receipt: Schema.Literal("not_found"),
    state: Schema.Literal("not_found"),
    terminal: liveTerminalSessionEffectSchema,
  }),
  Schema.Struct({
    checkedAt: recordedAtEffectSchema,
    ...reconciliationIdentityFields,
    method: Schema.Literal("terminal.mutation.reconcile"),
    next: Schema.Literal("reconcile-again"),
    receipt: Schema.Literal("unknown"),
    state: Schema.Literal("still_unknown"),
    terminal: liveTerminalSessionEffectSchema,
  }),
]).check(
  Schema.makeFilter(
    (value) =>
      value.terminal.id === value.terminalId &&
      value.terminal.generation >= value.terminalGeneration &&
      (value.state !== "acknowledged" ||
        (value.receipt.commandId === value.commandId &&
          value.receipt.operation === value.operation &&
          value.receipt.mutationSequence === value.mutationSequence &&
          value.receipt.terminalGeneration === value.terminalGeneration &&
          value.receipt.terminalId === value.terminalId)),
    { expected: "an exact terminal mutation reconciliation identity" },
  ),
);

const restartReconciliationIdentityFields = {
  checkedAt: recordedAtEffectSchema,
  commandId: protocolIdentifierEffectSchema,
  method: Schema.Literal("terminal.mutation.reconcile"),
  mutationSequence: boundedInt(1, MAX_TERMINAL_MUTATION_SEQUENCE),
  operation: Schema.Literal("restart"),
  originalReplay: Schema.Literal("forbidden"),
  plannedTargetTerminalGeneration: boundedInt(1, MAX_TERMINAL_GENERATION),
  sourceTerminalGeneration: boundedInt(1, MAX_TERMINAL_GENERATION),
  terminal: liveTerminalSessionEffectSchema,
  terminalId: protocolIdentifierEffectSchema,
};

const liveTerminalRestartReconcileResultStructEffectSchema = Schema.Union([
  Schema.Struct({
    ...restartReconciliationIdentityFields,
    effectPhase: Schema.Literal("not-found"),
    next: Schema.Literal("new-mutation-only"),
    receipt: Schema.Literal("not_found"),
    state: Schema.Literal("not_found"),
    targetAttempt: Schema.Literal("unknown"),
  }),
  Schema.Struct({
    ...restartReconciliationIdentityFields,
    effectPhase: Schema.Literal("target-start"),
    next: Schema.Literal("new-mutation-only"),
    receipt: restartMutationReceiptEffectSchema,
    state: Schema.Literal("acknowledged"),
    targetAttempt: Schema.Literal("attempted"),
  }),
  Schema.Struct({
    ...restartReconciliationIdentityFields,
    effectPhase: Schema.Literal("source-cleanup"),
    next: Schema.Literal("reconcile-again"),
    receipt: Schema.Literal("unknown"),
    state: Schema.Literal("still_unknown"),
    targetAttempt: Schema.Literal("not-attempted"),
  }),
  Schema.Struct({
    ...restartReconciliationIdentityFields,
    effectPhase: Schema.Literal("target-start"),
    next: Schema.Literal("reconcile-again"),
    receipt: Schema.Literal("unknown"),
    state: Schema.Literal("still_unknown"),
    targetAttempt: Schema.Literals(["attempted", "may-have-been-attempted"]),
  }),
]);

type RestartReconciliationValue =
  typeof liveTerminalRestartReconcileResultStructEffectSchema.Type;

const restartAcknowledgementMatches = (
  value: Extract<
    RestartReconciliationValue,
    { readonly state: "acknowledged" }
  >,
): boolean =>
  value.receipt.commandId === value.commandId &&
  value.receipt.mutationSequence === value.mutationSequence &&
  value.receipt.sourceTerminalGeneration === value.sourceTerminalGeneration &&
  value.receipt.terminalGeneration === value.plannedTargetTerminalGeneration &&
  value.receipt.terminalId === value.terminalId &&
  value.terminal.generation >= value.plannedTargetTerminalGeneration;

const restartUnknownProjectionMatches = (
  value: Extract<
    RestartReconciliationValue,
    { readonly state: "still_unknown" }
  >,
): boolean => {
  if (value.terminal.state !== "disconnected") return false;
  if (value.effectPhase === "source-cleanup") {
    return value.terminal.generation === value.sourceTerminalGeneration;
  }
  return (
    value.terminal.generation === value.plannedTargetTerminalGeneration &&
    value.terminal.cleanup.reason === "native_acknowledgement_lost"
  );
};

const restartReconciliationIsAdmitted = (
  value: RestartReconciliationValue,
): boolean => {
  if (
    value.sourceTerminalGeneration >= MAX_TERMINAL_GENERATION ||
    value.plannedTargetTerminalGeneration !==
      value.sourceTerminalGeneration + 1 ||
    value.terminal.id !== value.terminalId
  ) {
    return false;
  }
  if (value.state === "acknowledged") {
    return restartAcknowledgementMatches(value);
  }
  if (value.state === "not_found") {
    return value.terminal.generation >= value.sourceTerminalGeneration;
  }
  return restartUnknownProjectionMatches(value);
};

const liveTerminalRestartReconcileResultEffectSchema =
  liveTerminalRestartReconcileResultStructEffectSchema.check(
    Schema.makeFilter(restartReconciliationIsAdmitted, {
      expected: "a phase-exact restart reconciliation identity",
    }),
  );

export const liveTerminalReconcileResultEffectSchema = Schema.Union([
  liveTerminalOrdinaryReconcileResultEffectSchema,
  liveTerminalRestartReconcileResultEffectSchema,
]);
