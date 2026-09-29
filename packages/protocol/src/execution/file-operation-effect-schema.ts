import * as Schema from "effect/Schema";

import { aggregateRevisionEffectSchema } from "../aggregate/revision-effect-schema.js";
import { commandReceiptEffectSchema } from "../command-receipt/effect-schema.js";
import { protocolIdentifierEffectSchema } from "../envelope/envelope-effect-schema.js";

import {
  MAX_EXECUTION_FILE_PATH_SEGMENTS,
  MAX_EXECUTION_FILE_READ_BYTES,
  MAX_EXECUTION_FILE_RELATIVE_PATH_BYTES,
} from "./file-operation-version.js";
import { EXECUTION_SCHEMA_VERSION } from "./version.js";

const utf8Bytes = (value: string): number =>
  new TextEncoder().encode(value).byteLength;

const portableRelativePath = (value: string): boolean => {
  if (
    value.startsWith("/") ||
    value.includes("\\") ||
    value.includes("\0") ||
    /^[A-Za-z]:/u.test(value) ||
    utf8Bytes(value) > MAX_EXECUTION_FILE_RELATIVE_PATH_BYTES
  ) {
    return false;
  }
  const segments = value.split("/");
  return (
    segments.length <= MAX_EXECUTION_FILE_PATH_SEGMENTS &&
    segments.every(
      (segment) => segment.length > 0 && segment !== "." && segment !== "..",
    )
  );
};

const relativePathEffectSchema = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(MAX_EXECUTION_FILE_RELATIVE_PATH_BYTES),
  Schema.makeFilter(portableRelativePath, {
    expected:
      "a bounded portable relative path without empty, dot, dot-dot, backslash, drive, or NUL segments",
  }),
);

const decodedBase64Bytes = (value: string): number => {
  let padding = 0;
  if (value.endsWith("==")) padding = 2;
  else if (value.endsWith("=")) padding = 1;
  return (value.length / 4) * 3 - padding;
};

const boundedFileBytesEffectSchema = Schema.String.check(
  Schema.makeFilter(
    (value) =>
      /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u.test(
        value,
      ) && decodedBase64Bytes(value) <= MAX_EXECUTION_FILE_READ_BYTES,
    { expected: "base64 file content within 65536 decoded bytes" },
  ),
);

const contentDigestEffectSchema = Schema.String.check(
  Schema.isPattern(/^sha256:[0-9a-f]{64}$/u),
);

export const executionFileReadParametersEffectSchema = Schema.Struct({
  commandId: protocolIdentifierEffectSchema,
  expectedRevision: aggregateRevisionEffectSchema,
  instanceId: protocolIdentifierEffectSchema,
  relativePath: relativePathEffectSchema,
});

const executionFileReadOperationFields = {
  commandId: protocolIdentifierEffectSchema,
  id: protocolIdentifierEffectSchema,
  instanceId: protocolIdentifierEffectSchema,
  instanceRevision: aggregateRevisionEffectSchema,
  revision: aggregateRevisionEffectSchema,
  schemaVersion: Schema.Literal(EXECUTION_SCHEMA_VERSION),
};

const pendingExecutionFileReadOperationEffectSchema = Schema.Struct({
  ...executionFileReadOperationFields,
  state: Schema.Literals(["prepared", "running"]),
});

const succeededExecutionFileReadOperationEffectSchema = Schema.Struct({
  ...executionFileReadOperationFields,
  byteLength: Schema.Int.check(
    Schema.isBetween({ maximum: MAX_EXECUTION_FILE_READ_BYTES, minimum: 0 }),
  ),
  bytesBase64: boundedFileBytesEffectSchema,
  contentDigest: contentDigestEffectSchema,
  state: Schema.Literal("succeeded"),
});

const failedExecutionFileReadOperationEffectSchema = Schema.Struct({
  ...executionFileReadOperationFields,
  failure: Schema.Literals([
    "file_changed",
    "file_not_found",
    "file_not_regular",
    "file_too_large",
    "path_invalid",
  ]),
  state: Schema.Literal("failed"),
});

const unknownExecutionFileReadOperationEffectSchema = Schema.Struct({
  ...executionFileReadOperationFields,
  state: Schema.Literal("outcome_unknown"),
});

export const executionFileReadOperationEffectSchema = Schema.Union([
  pendingExecutionFileReadOperationEffectSchema,
  succeededExecutionFileReadOperationEffectSchema,
  failedExecutionFileReadOperationEffectSchema,
  unknownExecutionFileReadOperationEffectSchema,
]);

const executionFileReadResultStructEffectSchema = Schema.Struct({
  delivery: Schema.Literals(["duplicate", "new"]),
  method: Schema.Literal("execution.file.read"),
  operation: executionFileReadOperationEffectSchema,
  receipt: commandReceiptEffectSchema,
});

export const executionFileReadResultEffectSchema =
  executionFileReadResultStructEffectSchema.check(
    Schema.makeFilter(
      (result) =>
        result.receipt.actorId === "actor_local_user" &&
        result.receipt.method === result.method &&
        result.receipt.target.type === "execution_instance" &&
        result.receipt.target.id === result.operation.instanceId &&
        result.receipt.aggregateRevision ===
          result.operation.instanceRevision &&
        result.receipt.commandId === result.operation.commandId,
      { expected: "an exact receipt-backed execution file read projection" },
    ),
  );
