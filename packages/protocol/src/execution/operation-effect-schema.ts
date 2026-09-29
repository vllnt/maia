import * as Schema from "effect/Schema";

import { aggregateRevisionEffectSchema } from "../aggregate/revision-effect-schema.js";
import { commandReceiptEffectSchema } from "../command-receipt/effect-schema.js";
import { protocolIdentifierEffectSchema } from "../envelope/envelope-effect-schema.js";

import {
  MAX_EXECUTION_COMMAND_ARGUMENT_BYTES,
  MAX_EXECUTION_COMMAND_ARGUMENTS,
  MAX_EXECUTION_COMMAND_OUTPUT_BYTES,
  MAX_EXECUTION_COMMAND_PATH_BYTES,
  MAX_EXECUTION_COMMAND_TOTAL_ARGUMENT_BYTES,
} from "./operation-version.js";
import { EXECUTION_SCHEMA_VERSION } from "./version.js";

const utf8Bytes = (value: string): number =>
  new TextEncoder().encode(value).byteLength;
const commandTextEffectSchema = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(MAX_EXECUTION_COMMAND_ARGUMENT_BYTES),
  Schema.makeFilter((value) => !value.includes("\0"), {
    expected: "an execution argument without NUL bytes",
  }),
);
const executableEffectSchema = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(MAX_EXECUTION_COMMAND_PATH_BYTES),
  Schema.makeFilter(
    (value) =>
      !value.includes("\0") &&
      (value.startsWith("/") || /^[A-Za-z]:[\\/]/u.test(value)),
    { expected: "an absolute execution path without NUL bytes" },
  ),
);
const commandArgumentsEffectSchema = Schema.Array(
  commandTextEffectSchema,
).check(
  Schema.isMaxLength(MAX_EXECUTION_COMMAND_ARGUMENTS),
  Schema.makeFilter(
    (value) =>
      value.reduce((total, argument) => total + utf8Bytes(argument), 0) <=
      MAX_EXECUTION_COMMAND_TOTAL_ARGUMENT_BYTES,
    { expected: "execution arguments within 65536 UTF-8 bytes" },
  ),
);

const decodedBase64Bytes = (value: string): number => {
  let padding = 0;
  if (value.endsWith("==")) padding = 2;
  else if (value.endsWith("=")) padding = 1;
  return (value.length / 4) * 3 - padding;
};

const boundedOutputEffectSchema = Schema.String.check(
  Schema.makeFilter(
    (value) =>
      /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u.test(
        value,
      ) && decodedBase64Bytes(value) <= MAX_EXECUTION_COMMAND_OUTPUT_BYTES,
    { expected: "base64 execution output within 65536 decoded bytes" },
  ),
);

export const executionCommandRunParametersEffectSchema = Schema.Struct({
  argv: commandArgumentsEffectSchema,
  commandId: protocolIdentifierEffectSchema,
  executable: executableEffectSchema,
  expectedRevision: aggregateRevisionEffectSchema,
  instanceId: protocolIdentifierEffectSchema,
});

const executionCommandOperationFields = {
  commandId: protocolIdentifierEffectSchema,
  id: protocolIdentifierEffectSchema,
  instanceId: protocolIdentifierEffectSchema,
  instanceRevision: aggregateRevisionEffectSchema,
  revision: aggregateRevisionEffectSchema,
  schemaVersion: Schema.Literal(EXECUTION_SCHEMA_VERSION),
};

const pendingExecutionCommandOperationEffectSchema = Schema.Struct({
  ...executionCommandOperationFields,
  cleanup: Schema.Literal("pending"),
  state: Schema.Literals(["prepared", "running"]),
});

const executionCommandExitEffectSchema = Schema.Struct({
  code: Schema.NullOr(Schema.Int),
  signal: Schema.NullOr(
    Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64)),
  ),
});

const settledExecutionCommandOperationEffectSchema = Schema.Struct({
  ...executionCommandOperationFields,
  cleanup: Schema.Literal("clean"),
  exit: executionCommandExitEffectSchema,
  state: Schema.Literals(["failed", "succeeded"]),
  stderrBase64: boundedOutputEffectSchema,
  stdoutBase64: boundedOutputEffectSchema,
});

const unknownExecutionCommandOperationEffectSchema = Schema.Struct({
  ...executionCommandOperationFields,
  cleanup: Schema.Literal("unknown"),
  state: Schema.Literal("outcome_unknown"),
});

export const executionCommandOperationEffectSchema = Schema.Union([
  pendingExecutionCommandOperationEffectSchema,
  settledExecutionCommandOperationEffectSchema,
  unknownExecutionCommandOperationEffectSchema,
]);

const executionCommandRunResultStructEffectSchema = Schema.Struct({
  delivery: Schema.Literals(["duplicate", "new"]),
  method: Schema.Literal("execution.command.run"),
  operation: executionCommandOperationEffectSchema,
  receipt: commandReceiptEffectSchema,
});

export const executionCommandRunResultEffectSchema =
  executionCommandRunResultStructEffectSchema.check(
    Schema.makeFilter(
      (result) =>
        result.receipt.actorId === "actor_local_user" &&
        result.receipt.method === result.method &&
        result.receipt.target.type === "execution_instance" &&
        result.receipt.target.id === result.operation.instanceId &&
        result.receipt.aggregateRevision ===
          result.operation.instanceRevision &&
        result.receipt.commandId === result.operation.commandId,
      {
        expected:
          "an exact receipt-backed execution command operation projection",
      },
    ),
  );
