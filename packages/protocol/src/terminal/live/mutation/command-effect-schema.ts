import * as Schema from "effect/Schema";

import {
  aggregateRevisionEffectSchema,
  protocolIdentifierEffectSchema,
  recordedAtEffectSchema,
} from "../../../envelope/effect-schema.js";
import {
  boundedInt,
  inputBytesEffectSchema,
  liveTerminalExecutionCapabilityEffectSchema,
  liveTerminalSessionEffectSchema,
  viewportFields,
} from "../session/effect-schema.js";
import {
  MAX_TERMINAL_GENERATION,
  MAX_TERMINAL_INPUT_CHUNK_BYTES,
  MAX_TERMINAL_INPUT_SEQUENCE,
  MAX_TERMINAL_PROGRAM_ARGUMENT_BYTES,
  MAX_TERMINAL_PROGRAM_ARGUMENTS,
} from "../session/index.js";

import {
  acknowledged,
  liveTerminalRestartOutcomeUnknownEffectSchema,
  nativeUnknownMutation,
  unknownMutation,
  unknownWriteEffectSchema,
} from "./receipt-effect-schema.js";

export const commandFields = {
  commandId: protocolIdentifierEffectSchema,
};
export const terminalFields = {
  terminalId: protocolIdentifierEffectSchema,
};
export const expectedRevisionFields = {
  expectedTerminalRevision: aggregateRevisionEffectSchema,
};
const controllerFenceFields = {
  controller: Schema.Struct({
    epoch: aggregateRevisionEffectSchema,
    expiresAt: recordedAtEffectSchema,
    id: protocolIdentifierEffectSchema,
    revision: aggregateRevisionEffectSchema,
    terminalGeneration: boundedInt(1, MAX_TERMINAL_GENERATION),
    terminalId: protocolIdentifierEffectSchema,
  }),
};

const programArgumentEffectSchema = Schema.String.check(
  Schema.isPattern(/^[^\0]*$/u),
  Schema.makeFilter(
    (value) =>
      new TextEncoder().encode(value).byteLength <=
      MAX_TERMINAL_PROGRAM_ARGUMENT_BYTES,
    {
      expected: `an argument of at most ${String(MAX_TERMINAL_PROGRAM_ARGUMENT_BYTES)} bytes`,
    },
  ),
);

/** The protocol bounds the shape; the Node's Terminal policy lists the names. */
const liveTerminalProgramEffectSchema = Schema.Struct({
  argv: Schema.Array(programArgumentEffectSchema).check(
    Schema.isMaxLength(MAX_TERMINAL_PROGRAM_ARGUMENTS),
  ),
  name: Schema.String.check(Schema.isPattern(/^[a-z][a-z0-9-]{0,31}$/u)),
});

export const liveTerminalCreateParametersEffectSchema = Schema.Struct({
  ...commandFields,
  ...viewportFields,
  expectedRevision: Schema.Literal("0"),
  mode: Schema.Literal("interactive"),
  program: Schema.optional(liveTerminalProgramEffectSchema),
  workspaceId: protocolIdentifierEffectSchema,
});

export const fencedMutationFields = {
  ...commandFields,
  ...controllerFenceFields,
  ...expectedRevisionFields,
  ...terminalFields,
};

export const liveTerminalWriteParametersEffectSchema = Schema.Struct({
  ...fencedMutationFields,
  bytesBase64: inputBytesEffectSchema,
  inputId: protocolIdentifierEffectSchema,
  inputSequence: boundedInt(1, MAX_TERMINAL_INPUT_SEQUENCE),
});

export const liveTerminalResizeParametersEffectSchema = Schema.Struct({
  ...fencedMutationFields,
  ...viewportFields,
});

export const liveTerminalSignalParametersEffectSchema = Schema.Struct({
  ...fencedMutationFields,
  signal: Schema.Literals(["hangup", "interrupt", "terminate"]),
});

export const liveTerminalCloseParametersEffectSchema =
  Schema.Struct(fencedMutationFields);
export const liveTerminalRestartParametersEffectSchema =
  Schema.Struct(fencedMutationFields);

export const liveTerminalDeleteParametersEffectSchema = Schema.Struct({
  ...commandFields,
  ...expectedRevisionFields,
  ...terminalFields,
  terminalGeneration: boundedInt(1, MAX_TERMINAL_GENERATION),
});

const liveTerminalCreateAcknowledgedResultEffectSchema = acknowledged({
  accepted: Schema.Literal(true),
  delivery: Schema.Literals(["duplicate", "new"]),
  method: Schema.Literal("terminal.create"),
  terminal: liveTerminalSessionEffectSchema,
}).check(
  Schema.makeFilter(
    (value) =>
      value.delivery === value.receipt.delivery &&
      value.receipt.method === value.method &&
      value.receipt.operation === "create" &&
      value.receipt.terminalGeneration === value.terminal.generation &&
      value.receipt.terminalId === value.terminal.id &&
      value.receipt.terminalRevision === value.terminal.revision,
    { expected: "an acknowledged terminal creation matching its receipt" },
  ),
);

export const liveTerminalCreateResultEffectSchema = Schema.Union([
  liveTerminalCreateAcknowledgedResultEffectSchema,
  nativeUnknownMutation("terminal.create", "create"),
]);

const liveTerminalWriteAcknowledgedResultEffectSchema = acknowledged({
  acceptedBytes: boundedInt(1, MAX_TERMINAL_INPUT_CHUNK_BYTES),
  inputId: protocolIdentifierEffectSchema,
  inputSequence: boundedInt(1, MAX_TERMINAL_INPUT_SEQUENCE),
  method: Schema.Literal("terminal.input.write"),
  terminal: liveTerminalSessionEffectSchema,
}).check(
  Schema.makeFilter(
    (value) =>
      value.receipt.method === value.method &&
      value.receipt.operation === "write" &&
      value.receipt.terminalGeneration === value.terminal.generation &&
      value.receipt.terminalId === value.terminal.id &&
      value.receipt.terminalRevision === value.terminal.revision &&
      value.receipt.nativeAcknowledgement.fact ===
        "pty_master_all_bytes_accepted" &&
      value.receipt.nativeAcknowledgement.acceptedBytes ===
        value.acceptedBytes &&
      value.receipt.nativeAcknowledgement.byteLength === value.acceptedBytes &&
      value.receipt.nativeAcknowledgement.inputId === value.inputId &&
      value.receipt.nativeAcknowledgement.inputSequence === value.inputSequence,
    { expected: "a terminal write matching its native acknowledgement" },
  ),
);

export const liveTerminalWriteResultEffectSchema = Schema.Union([
  liveTerminalWriteAcknowledgedResultEffectSchema,
  unknownWriteEffectSchema,
]);

const sessionMutationResult = <
  const TMethod extends
    | "terminal.session.close"
    | "terminal.session.resize"
    | "terminal.session.signal",
  const TOperation extends "close" | "resize" | "signal",
>(
  method: TMethod,
  operation: TOperation,
) =>
  Schema.Union([
    acknowledged({
      method: Schema.Literal(method),
      terminal: liveTerminalSessionEffectSchema,
    }).check(
      Schema.makeFilter(
        (value) =>
          value.receipt.method === value.method &&
          value.receipt.operation === operation &&
          value.receipt.terminalGeneration === value.terminal.generation &&
          value.receipt.terminalId === value.terminal.id &&
          value.receipt.terminalRevision === value.terminal.revision,
        { expected: `a ${operation} terminal matching its mutation receipt` },
      ),
    ),
    nativeUnknownMutation(method, operation),
  ]);

export const liveTerminalResizeResultEffectSchema = sessionMutationResult(
  "terminal.session.resize",
  "resize",
);
export const liveTerminalSignalResultEffectSchema = sessionMutationResult(
  "terminal.session.signal",
  "signal",
);
export const liveTerminalCloseResultEffectSchema = sessionMutationResult(
  "terminal.session.close",
  "close",
);
const liveTerminalRestartAcknowledgedResultEffectSchema = acknowledged({
  method: Schema.Literal("terminal.session.restart"),
  terminal: liveTerminalSessionEffectSchema,
}).check(
  Schema.makeFilter(
    (value) =>
      value.receipt.method === value.method &&
      value.receipt.operation === "restart" &&
      value.receipt.terminalGeneration === value.terminal.generation &&
      value.receipt.terminalId === value.terminal.id &&
      value.receipt.terminalRevision === value.terminal.revision &&
      value.receipt.sourceTerminalGeneration < MAX_TERMINAL_GENERATION &&
      value.terminal.generation === value.receipt.sourceTerminalGeneration + 1,
    { expected: "a restart terminal matching its source and target receipt" },
  ),
);
export const liveTerminalRestartResultEffectSchema = Schema.Union([
  liveTerminalRestartAcknowledgedResultEffectSchema,
  liveTerminalRestartOutcomeUnknownEffectSchema,
]);

export const liveTerminalDeleteResultEffectSchema = Schema.Union([
  acknowledged({
    capability: liveTerminalExecutionCapabilityEffectSchema,
    deletedAt: recordedAtEffectSchema,
    method: Schema.Literal("terminal.session.delete"),
    terminalGeneration: boundedInt(1, MAX_TERMINAL_GENERATION),
    terminalId: protocolIdentifierEffectSchema,
  }).check(
    Schema.makeFilter(
      (value) =>
        value.receipt.method === value.method &&
        value.receipt.operation === "delete" &&
        value.receipt.terminalGeneration === value.terminalGeneration &&
        value.receipt.terminalId === value.terminalId,
      { expected: "a terminal deletion matching its mutation receipt" },
    ),
  ),
  unknownMutation("terminal.session.delete", "delete"),
]);
