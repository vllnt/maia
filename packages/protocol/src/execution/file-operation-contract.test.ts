import { Buffer } from "node:buffer";

import { expect, it } from "vitest";

import {
  executionFileReadParametersSchema,
  executionFileReadResultSchema,
  MAX_EXECUTION_FILE_READ_BYTES,
  MAX_EXECUTION_FILE_RELATIVE_PATH_BYTES,
} from "../execution-candidate.js";

const parameters = {
  commandId: "command_file_read",
  expectedRevision: "1",
  instanceId: "exec_file_read",
  relativePath: "src/index.ts",
};

it("accepts one bounded portable execution file read", () => {
  expect(executionFileReadParametersSchema.parse(parameters)).toEqual(
    parameters,
  );
  const bytes = Buffer.from("hello\n", "utf8");
  const result = {
    delivery: "new",
    method: "execution.file.read",
    operation: {
      byteLength: bytes.byteLength,
      bytesBase64: bytes.toString("base64"),
      commandId: parameters.commandId,
      contentDigest:
        "sha256:5891b5b522d5df086d0ff0b110fbd9d21bb4fc7163af34d08286a2e846f6be03",
      id: "operation_file_read",
      instanceId: parameters.instanceId,
      instanceRevision: "2",
      revision: "3",
      schemaVersion: "maia.execution/v1alpha1",
      state: "succeeded",
    },
    receipt: {
      actorId: "actor_local_user",
      aggregateRevision: "2",
      commandId: parameters.commandId,
      createdAt: "2026-08-20T00:00:00.000Z",
      eventCursor: "1",
      method: "execution.file.read",
      receiptId: "receipt_file_read",
      schemaVersion: 1,
      state: "succeeded",
      target: { id: parameters.instanceId, type: "execution_instance" },
      updatedAt: "2026-08-20T00:00:00.000Z",
    },
  } as const;
  expect(executionFileReadResultSchema.parse(result)).toEqual(result);
});

it("rejects path escapes and bounded-content violations", () => {
  [
    "",
    ".",
    "..",
    "../secret",
    "src/../secret",
    "/etc/passwd",
    "C:/secret",
    "src\\secret",
    "src//secret",
    "src/./secret",
    "src/\0secret",
    `${"a".repeat(MAX_EXECUTION_FILE_RELATIVE_PATH_BYTES)}/b`,
  ].forEach((relativePath) => {
    expect(
      executionFileReadParametersSchema.safeParse({
        ...parameters,
        relativePath,
      }).success,
    ).toBe(false);
  });

  const oversized = Buffer.alloc(MAX_EXECUTION_FILE_READ_BYTES + 1).toString(
    "base64",
  );
  expect(
    executionFileReadResultSchema.safeParse({
      delivery: "new",
      method: "execution.file.read",
      operation: {
        byteLength: MAX_EXECUTION_FILE_READ_BYTES + 1,
        bytesBase64: oversized,
        commandId: parameters.commandId,
        contentDigest: `sha256:${"0".repeat(64)}`,
        id: "operation_file_read",
        instanceId: parameters.instanceId,
        instanceRevision: "2",
        revision: "3",
        schemaVersion: "maia.execution/v1alpha1",
        state: "succeeded",
      },
      receipt: {
        actorId: "actor_local_user",
        aggregateRevision: "2",
        commandId: parameters.commandId,
        createdAt: "2026-08-20T00:00:00.000Z",
        eventCursor: "1",
        method: "execution.file.read",
        receiptId: "receipt_file_read",
        schemaVersion: 1,
        state: "succeeded",
        target: { id: parameters.instanceId, type: "execution_instance" },
        updatedAt: "2026-08-20T00:00:00.000Z",
      },
    }).success,
  ).toBe(false);
});
