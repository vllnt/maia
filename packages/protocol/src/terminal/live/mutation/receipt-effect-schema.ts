import * as Schema from "effect/Schema";

import {
  aggregateRevisionEffectSchema,
  protocolIdentifierEffectSchema,
  recordedAtEffectSchema,
} from "../../../envelope/effect-schema.js";
import {
  boundedInt,
  liveTerminalExecutionCapabilityEffectSchema,
  liveTerminalSessionEffectSchema,
  nativeSequenceFields,
  viewportFields,
} from "../session/effect-schema.js";
import {
  LIVE_TERMINAL_MUTATION_SCHEMA_VERSION,
  MAX_TERMINAL_GENERATION,
  MAX_TERMINAL_INPUT_CHUNK_BYTES,
  MAX_TERMINAL_INPUT_SEQUENCE,
  MAX_TERMINAL_MUTATION_SEQUENCE,
} from "../session/index.js";

import type { LiveTerminalOperation } from "./receipt.js";

const sha256EffectSchema = Schema.String.check(
  Schema.isBetweenLength(64, 64),
  Schema.isPattern(/^[a-f0-9]{64}$/u),
);

const mutationReceiptFields = {
  actorId: Schema.Literal("actor_local_user"),
  capability: liveTerminalExecutionCapabilityEffectSchema,
  commandId: protocolIdentifierEffectSchema,
  delivery: Schema.Literals(["duplicate", "new"]),
  mutationSequence: boundedInt(1, MAX_TERMINAL_MUTATION_SEQUENCE),
  receiptId: protocolIdentifierEffectSchema,
  recordedAt: recordedAtEffectSchema,
  schemaVersion: Schema.Literal(LIVE_TERMINAL_MUTATION_SCHEMA_VERSION),
  terminalGeneration: boundedInt(1, MAX_TERMINAL_GENERATION),
  terminalId: protocolIdentifierEffectSchema,
  terminalRevision: aggregateRevisionEffectSchema,
};

const nonNativeReceipt = <
  const TMethod extends string,
  const TOperation extends LiveTerminalOperation,
>(
  method: TMethod,
  operation: TOperation,
) =>
  Schema.Struct({
    ...mutationReceiptFields,
    method: Schema.Literal(method),
    nativeAcknowledgement: Schema.Struct({
      fact: Schema.Literal("not_applicable"),
    }),
    operation: Schema.Literal(operation),
  });

export const restartMutationReceiptEffectSchema = Schema.Struct({
  ...mutationReceiptFields,
  method: Schema.Literal("terminal.session.restart"),
  nativeAcknowledgement: Schema.Struct({
    fact: Schema.Literal("generation_started"),
    previousCleanup: Schema.Literal("known_identity_members_complete"),
  }),
  operation: Schema.Literal("restart"),
  sourceTerminalGeneration: boundedInt(1, MAX_TERMINAL_GENERATION),
}).check(
  Schema.makeFilter(
    (value) =>
      value.sourceTerminalGeneration < MAX_TERMINAL_GENERATION &&
      value.terminalGeneration === value.sourceTerminalGeneration + 1,
    { expected: "a restart receipt for the exact next generation" },
  ),
);

export const liveTerminalMutationReceiptEffectSchema = Schema.Union([
  Schema.Struct({
    ...mutationReceiptFields,
    ...nativeSequenceFields,
    method: Schema.Literal("terminal.create"),
    nativeAcknowledgement: Schema.Struct({
      fact: Schema.Literal("generation_started"),
    }),
    operation: Schema.Literal("create"),
  }),
  nonNativeReceipt("terminal.controller.request", "controller.request"),
  nonNativeReceipt("terminal.controller.acquire", "controller.acquire"),
  nonNativeReceipt("terminal.controller.renew", "controller.renew"),
  nonNativeReceipt("terminal.controller.release", "controller.release"),
  Schema.Struct({
    ...mutationReceiptFields,
    ...nativeSequenceFields,
    method: Schema.Literal("terminal.input.write"),
    nativeAcknowledgement: Schema.Struct({
      acceptedBytes: boundedInt(1, MAX_TERMINAL_INPUT_CHUNK_BYTES),
      byteLength: boundedInt(1, MAX_TERMINAL_INPUT_CHUNK_BYTES),
      fact: Schema.Literal("pty_master_all_bytes_accepted"),
      inputId: protocolIdentifierEffectSchema,
      inputSequence: boundedInt(1, MAX_TERMINAL_INPUT_SEQUENCE),
      sha256: sha256EffectSchema,
    }),
    operation: Schema.Literal("write"),
  }),
  Schema.Struct({
    ...mutationReceiptFields,
    ...nativeSequenceFields,
    method: Schema.Literal("terminal.session.resize"),
    nativeAcknowledgement: Schema.Struct({
      ...viewportFields,
      fact: Schema.Literal("tiocswinsz_succeeded"),
    }),
    operation: Schema.Literal("resize"),
  }),
  Schema.Struct({
    ...mutationReceiptFields,
    ...nativeSequenceFields,
    method: Schema.Literal("terminal.session.signal"),
    nativeAcknowledgement: Schema.Struct({
      fact: Schema.Literal("tiocsig_succeeded"),
      signal: Schema.Literals(["hangup", "interrupt", "terminate"]),
    }),
    operation: Schema.Literal("signal"),
  }),
  Schema.Struct({
    ...mutationReceiptFields,
    ...nativeSequenceFields,
    method: Schema.Literal("terminal.session.close"),
    nativeAcknowledgement: Schema.Struct({
      fact: Schema.Literal("known_identity_members_complete"),
      unknownSurvivorExclusion: Schema.Literal("unavailable"),
    }),
    operation: Schema.Literal("close"),
  }),
  restartMutationReceiptEffectSchema,
  nonNativeReceipt("terminal.session.delete", "delete"),
]);

const outcomeUnknownFields = {
  capability: liveTerminalExecutionCapabilityEffectSchema,
  commandId: protocolIdentifierEffectSchema,
  mutationSequence: boundedInt(1, MAX_TERMINAL_MUTATION_SEQUENCE),
  outcome: Schema.Literal("outcome_unknown"),
  reconciliation: Schema.Literal("terminal.mutation.reconcile-required"),
  replay: Schema.Literal("forbidden"),
  terminalGeneration: boundedInt(1, MAX_TERMINAL_GENERATION),
  terminalId: protocolIdentifierEffectSchema,
};

export const unknownMutation = <
  const TMethod extends string,
  const TOperation extends Exclude<LiveTerminalOperation, "write">,
>(
  method: TMethod,
  operation: TOperation,
) =>
  Schema.Struct({
    ...outcomeUnknownFields,
    method: Schema.Literal(method),
    operation: Schema.Literal(operation),
  });

export const nativeUnknownMutation = <
  const TMethod extends string,
  const TOperation extends Exclude<LiveTerminalOperation, "write">,
>(
  method: TMethod,
  operation: TOperation,
) =>
  Schema.Struct({
    ...outcomeUnknownFields,
    ...nativeSequenceFields,
    method: Schema.Literal(method),
    operation: Schema.Literal(operation),
  });

export const unknownWriteEffectSchema = Schema.Struct({
  ...outcomeUnknownFields,
  ...nativeSequenceFields,
  byteLength: boundedInt(1, MAX_TERMINAL_INPUT_CHUNK_BYTES),
  inputId: protocolIdentifierEffectSchema,
  inputSequence: boundedInt(1, MAX_TERMINAL_INPUT_SEQUENCE),
  method: Schema.Literal("terminal.input.write"),
  operation: Schema.Literal("write"),
  sha256: sha256EffectSchema,
});

const restartUnknownBaseFields = {
  capability: liveTerminalExecutionCapabilityEffectSchema,
  commandId: protocolIdentifierEffectSchema,
  method: Schema.Literal("terminal.session.restart"),
  mutationSequence: boundedInt(1, MAX_TERMINAL_MUTATION_SEQUENCE),
  operation: Schema.Literal("restart"),
  outcome: Schema.Literal("outcome_unknown"),
  plannedTargetTerminalGeneration: boundedInt(1, MAX_TERMINAL_GENERATION),
  reconciliation: Schema.Literal("terminal.mutation.reconcile-required"),
  replay: Schema.Literal("forbidden"),
  sourceTerminalGeneration: boundedInt(1, MAX_TERMINAL_GENERATION),
  terminal: liveTerminalSessionEffectSchema,
  terminalId: protocolIdentifierEffectSchema,
};

export const liveTerminalRestartOutcomeUnknownEffectSchema = Schema.Union([
  Schema.Struct({
    ...restartUnknownBaseFields,
    effectPhase: Schema.Literal("source-cleanup"),
    targetAttempt: Schema.Literal("not-attempted"),
  }),
  Schema.Struct({
    ...restartUnknownBaseFields,
    effectPhase: Schema.Literal("target-start"),
    targetAttempt: Schema.Literals(["attempted", "may-have-been-attempted"]),
  }),
]).check(
  Schema.makeFilter(
    (value) =>
      value.sourceTerminalGeneration < MAX_TERMINAL_GENERATION &&
      value.plannedTargetTerminalGeneration ===
        value.sourceTerminalGeneration + 1 &&
      value.terminal.id === value.terminalId &&
      value.terminal.state === "disconnected" &&
      value.terminal.cleanup.state === "unknown" &&
      (value.effectPhase === "source-cleanup"
        ? value.terminal.generation === value.sourceTerminalGeneration
        : value.terminal.generation === value.plannedTargetTerminalGeneration &&
          value.terminal.cleanup.reason === "native_acknowledgement_lost"),
    { expected: "a phase-exact unknown restart generation projection" },
  ),
);

export const liveTerminalMutationOutcomeUnknownEffectSchema = Schema.Union([
  nativeUnknownMutation("terminal.create", "create"),
  unknownMutation("terminal.controller.request", "controller.request"),
  unknownMutation("terminal.controller.acquire", "controller.acquire"),
  unknownMutation("terminal.controller.renew", "controller.renew"),
  unknownMutation("terminal.controller.release", "controller.release"),
  unknownWriteEffectSchema,
  nativeUnknownMutation("terminal.session.resize", "resize"),
  nativeUnknownMutation("terminal.session.signal", "signal"),
  nativeUnknownMutation("terminal.session.close", "close"),
  liveTerminalRestartOutcomeUnknownEffectSchema,
  unknownMutation("terminal.session.delete", "delete"),
]);

export const acknowledged = <TFields extends Schema.Struct.Fields>(
  fields: TFields,
) =>
  Schema.Struct({
    ...fields,
    outcome: Schema.Literal("acknowledged"),
    receipt: liveTerminalMutationReceiptEffectSchema,
  });
